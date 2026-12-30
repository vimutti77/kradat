/** Reads files with a key and its certificates: PKCS #12 (RFC 7292), as `.p12` or `.pfx`. */

import { plainBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { sha1, sha256, sha384, sha512 } from "../syntax/hashes";
import { needKind } from "../syntax/options";
import { Asn1, concat, sameBytes } from "./asn1";
import { Certificate } from "./certificate";
import { decryptCbc, rc2, tripleDes } from "./old-ciphers";
import { createSigner, type Signer } from "./signer";
import { type AnyHash, source, subtle } from "./web-crypto";

/**
 * A hash for the old way to make keys. Web Crypto does not have that way, and to wait for each of its many
 * thousand rounds would take long.
 */
interface Hash {
  name: AnyHash;
  of: (data: Uint8Array) => Uint8Array;
  /** How many bytes it gives */
  size: number;
  /** How many bytes it takes at a time */
  block: number;
}

const SHA_1: Hash = { name: "SHA-1", of: sha1, size: 20, block: 64 };

const DATA = "1.2.840.113549.1.7.1";
const ENCRYPTED_DATA = "1.2.840.113549.1.7.6";
const LOCAL_KEY_ID = "1.2.840.113549.1.9.21";
const X509_CERTIFICATE = "1.2.840.113549.1.9.22.1";

/** What a file can have in it (RFC 7292, 4.2) */
const KEY = "1.2.840.113549.1.12.10.1.1";
const ENCRYPTED_KEY = "1.2.840.113549.1.12.10.1.2";
const CERTIFICATE = "1.2.840.113549.1.12.10.1.3";
const NESTED = "1.2.840.113549.1.12.10.1.6";

/** Hashes that check whether the password is right */
const MAC_HASHES: Record<string, Hash> = {
  "1.3.14.3.2.26": SHA_1,
  "2.16.840.1.101.3.4.2.1": { name: "SHA-256", of: sha256, size: 32, block: 64 },
  "2.16.840.1.101.3.4.2.2": { name: "SHA-384", of: sha384, size: 48, block: 128 },
  "2.16.840.1.101.3.4.2.3": { name: "SHA-512", of: sha512, size: 64, block: 128 },
};

/** Encryption from before AES (RFC 7292, appendix C) */
const OLD_SCHEMES: Record<string, { cipher: typeof rc2; keySize: number }> = {
  "1.2.840.113549.1.12.1.3": { cipher: tripleDes, keySize: 24 },
  "1.2.840.113549.1.12.1.4": { cipher: tripleDes, keySize: 16 },
  "1.2.840.113549.1.12.1.5": { cipher: rc2, keySize: 16 },
  "1.2.840.113549.1.12.1.6": { cipher: rc2, keySize: 5 },
};

/** Encryption with a key made by PBKDF2 (RFC 8018) */
const PBES2 = "1.2.840.113549.1.5.13";
const PBKDF2 = "1.2.840.113549.1.5.12";
const TRIPLE_DES = "1.2.840.113549.3.7";
const KEY_SIZES: Record<string, number> = /* @__PURE__ */ (() => ({
  [TRIPLE_DES]: 24,
  "2.16.840.1.101.3.4.1.2": 16,
  "2.16.840.1.101.3.4.1.22": 24,
  "2.16.840.1.101.3.4.1.42": 32,
}))();
const PBKDF2_HASHES: Record<string, AnyHash> = {
  "1.2.840.113549.2.7": "SHA-1",
  "1.2.840.113549.2.9": "SHA-256",
  "1.2.840.113549.2.10": "SHA-384",
  "1.2.840.113549.2.11": "SHA-512",
};

/** More would only keep the computer busy. Files have up to a few hundred thousand */
const MAX_ITERATIONS = 10_000_000;

interface Entry {
  /** Which key and certificate belong together */
  id: Uint8Array | undefined;
  value: Uint8Array;
}

interface Content {
  /** Keys in the format PKCS #8 */
  keys: Entry[];
  certificates: Entry[];
}

/**
 * Load a `.p12` or `.pfx` file, to sign with it. If the password is wrong, there is an error with
 * the code `password`.
 *
 * @param file The bytes of the file
 * @param password The password of the file. It can be empty
 */
export async function loadP12(file: Uint8Array | ArrayBuffer, password: string): Promise<Signer> {
  needKind(password, "text", "password");

  const root = Asn1.read(plainBytes(file));
  const safe = root.at(1);

  if (safe.at(0).oid !== DATA) {
    throw unsupported("a file that is protected with a key instead of a password");
  }

  const content = safe.at(1).at(0).octets;
  const old = await passwordFor(password, content, root.items[2]);
  const { keys, certificates } = await readContents(content, { password, old });
  const [key] = keys;

  if (!key) {
    throw new PdfError("invalid-file", "The file has no key to sign with");
  }

  const isOwn = ({ id }: Entry): boolean =>
    id !== undefined && key.id !== undefined && sameBytes(id, key.id);
  // Its own certificate is the first one if the file does not say it
  const sorted = [
    ...certificates.filter(isOwn),
    ...certificates.filter(entry => !isOwn(entry)),
  ].map(({ value }) => new Certificate(value));

  return createSigner({ key: key.value, certificates: sorted });
}

const unsupported = (what: string): PdfError =>
  new PdfError("unsupported", `The .p12 file uses ${what}, which Kradat cannot read`);

const wrongPassword = (): PdfError =>
  new PdfError("password", "The password of the .p12 file is wrong");

const iterationsIn = (value: Asn1 | undefined): number => {
  const count = value?.integer ?? 1;

  if (count > MAX_ITERATIONS) {
    throw unsupported(`${count} iterations to derive a key`);
  }

  return count;
};

/** The password as the old schemes take it, after a check whether it is right (RFC 7292, 5.1). */
async function passwordFor(
  password: string,
  content: Uint8Array,
  mac: Asn1 | undefined,
): Promise<Uint8Array> {
  // UTF-16 with a zero at the end
  const full = new Uint8Array(password.length * 2 + 2);

  for (let i = 0; i < password.length; i++) {
    full[i * 2] = password.charCodeAt(i) >> 8;
    full[i * 2 + 1] = password.charCodeAt(i);
  }

  const hash = mac && MAC_HASHES[mac.at(0).at(0).at(0).oid];

  if (!hash) {
    // It has no check, or a newer one. Then decrypting tells if the password is wrong
    return full;
  }

  const expected = mac.at(0).at(1).octets;
  const salt = mac.at(1).octets;
  const iterations = iterationsIn(mac.items[2]);

  // Programs do not agree about what an empty password is
  for (const candidate of password === "" ? [full, new Uint8Array(0)] : [full]) {
    const key = deriveKey(hash, 3, { password: candidate, salt, iterations }, hash.size);

    if (sameBytes(await hmac(hash.name, key, content), expected)) {
      return candidate;
    }
  }

  throw wrongPassword();
}

async function hmac(hash: AnyHash, key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const algorithm = { name: "HMAC", hash };
  const secret = await subtle().importKey("raw", source(key), algorithm, false, ["sign"]);

  return new Uint8Array(await subtle().sign("HMAC", secret, source(data)));
}

/** Make a key, or something else from a password: `purpose` 1 is a key, 2 an IV, and 3 a MAC. */
function deriveKey(
  hash: Hash,
  purpose: 1 | 2 | 3,
  { password, salt, iterations }: { password: Uint8Array; salt: Uint8Array; iterations: number },
  length: number,
): Uint8Array {
  const { block } = hash;
  const repeat = (bytes: Uint8Array): Uint8Array =>
    Uint8Array.from(
      { length: Math.ceil(bytes.length / block) * block },
      (_, i) => bytes[i % bytes.length],
    );
  const input = concat([repeat(salt), repeat(password)]);
  const parts: Uint8Array[] = [];

  for (let size = 0; size < length; size += hash.size) {
    let part = hash.of(concat([new Uint8Array(block).fill(purpose), input]));

    for (let i = 1; i < iterations; i++) {
      part = hash.of(part);
    }

    parts.push(part);

    // Add the result and 1 to each block of the input, as large numbers
    for (let start = 0; start < input.length; start += block) {
      let carry = 1;

      for (let i = block - 1; i >= 0; i--) {
        carry += input[start + i] + part[i % part.length];
        input[start + i] = carry;
        carry >>= 8;
      }
    }
  }

  return concat(parts).subarray(0, length);
}

interface Passwords {
  password: string;
  /** For the old schemes */
  old: Uint8Array;
}

async function readContents(content: Uint8Array, passwords: Passwords): Promise<Content> {
  const found: Content = { keys: [], certificates: [] };

  for (const part of Asn1.read(content).items) {
    const type = part.at(0).oid;

    if (type === DATA) {
      await readBags(part.at(1).at(0).octets, passwords, found);
    } else if (type === ENCRYPTED_DATA) {
      const encrypted = part.at(1).at(0).at(1);
      const data = await decrypt(encrypted.at(1), encrypted.at(2).octets, passwords);

      await readBags(data, passwords, found);
    } else {
      throw unsupported("a certificate for its encryption");
    }
  }

  return found;
}

async function readBags(bytes: Uint8Array, passwords: Passwords, found: Content): Promise<void> {
  for (const bag of Asn1.read(bytes).items) {
    const type = bag.at(0).oid;
    const value = bag.at(1).at(0);
    const id = bag.items[2]?.items.find(attribute => attribute.at(0).oid === LOCAL_KEY_ID);
    const entry = { id: id?.at(1).at(0).octets };

    if (type === KEY) {
      found.keys.push({ ...entry, value: value.bytes });
    } else if (type === ENCRYPTED_KEY) {
      const key = await decrypt(value.at(0), value.at(1).octets, passwords);

      found.keys.push({ ...entry, value: key });
    } else if (type === CERTIFICATE && value.at(0).oid === X509_CERTIFICATE) {
      found.certificates.push({ ...entry, value: value.at(1).at(0).octets });
    } else if (type === NESTED) {
      await readBags(value.bytes, passwords, found);
    }
  }
}

async function decrypt(
  algorithm: Asn1,
  data: Uint8Array,
  { password, old }: Passwords,
): Promise<Uint8Array> {
  const scheme = algorithm.at(0).oid;
  let result: Uint8Array | undefined;

  if (scheme === PBES2) {
    result = await decryptPbes2(algorithm.at(1), data, password);
  } else {
    const known = OLD_SCHEMES[scheme];

    if (!known) {
      throw unsupported(`an encryption (${scheme})`);
    }

    const params = algorithm.at(1);
    const input = {
      password: old,
      salt: params.at(0).octets,
      iterations: iterationsIn(params.at(1)),
    };
    const key = deriveKey(SHA_1, 1, input, known.keySize);

    result = decryptCbc(known.cipher(key), deriveKey(SHA_1, 2, input, 8), data);
  }

  if (!result) {
    throw wrongPassword();
  }

  return result;
}

async function decryptPbes2(
  params: Asn1,
  data: Uint8Array,
  password: string,
): Promise<Uint8Array | undefined> {
  const derivation = params.at(0);
  const encryption = params.at(1);
  const cipher = encryption.at(0).oid;
  const keySize = KEY_SIZES[cipher];
  const [salt, iterations, ...options] = derivation.at(1).items;
  // The size of the key can come before it
  const prf = options.find(({ tag }) => tag === 0x30)?.at(0).oid ?? "1.2.840.113549.2.7";
  const hash = PBKDF2_HASHES[prf];

  if (derivation.at(0).oid !== PBKDF2 || !keySize || !hash) {
    throw unsupported(`an encryption (${derivation.at(0).oid}, ${prf}, ${cipher})`);
  }

  const crypto = subtle();
  const secret = await crypto.importKey(
    "raw",
    source(new TextEncoder().encode(password)),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.deriveBits(
    { name: "PBKDF2", hash, salt: source(salt.octets), iterations: iterationsIn(iterations) },
    secret,
    keySize * 8,
  );
  const iv = encryption.at(1).octets;

  if (cipher === TRIPLE_DES) {
    return decryptCbc(tripleDes(new Uint8Array(bits)), iv, data);
  }

  const key = await crypto.importKey("raw", bits, "AES-CBC", false, ["decrypt"]);

  try {
    return new Uint8Array(
      await crypto.decrypt({ name: "AES-CBC", iv: source(iv) }, key, source(data)),
    );
  } catch {
    // The padding at the end is wrong, and so is the password
    return undefined;
  }
}
