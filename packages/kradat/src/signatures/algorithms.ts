/** The algorithms of signatures: what they are called in files, and how to check with them. */

import { needWord, PdfError } from "../syntax/errors";
import { needKind } from "../syntax/options";
import { Asn1, concat, integer, NULL, oid, sequence, Tag, tagged } from "./asn1";
import { type AnyHash, type HashName, source, subtle } from "./web-crypto";

/** How a signature is made, with the names of Web Crypto. */
export type SignatureAlgorithm =
  | { name: "RSASSA-PKCS1-v1_5" | "RSA-PSS" | "ECDSA"; hash: HashName }
  /** Few programs for PDF files know it yet */
  | { name: "Ed25519" };

/** SHA-1 is not one of them: others can make a document with the same hash */
const SAFE_HASHES: Record<HashName, true> = { "SHA-256": true, "SHA-384": true, "SHA-512": true };

/** Without TypeScript, it can be anything. */
export function checkAlgorithm(algorithm: SignatureAlgorithm): void {
  needKind(algorithm, "object", "algorithm of a signer");
  needWord(KEY_TYPES, algorithm.name, "algorithm of a signer");

  if (algorithm.name !== "Ed25519") {
    needWord(SAFE_HASHES, algorithm.hash, "hash of a signer");
  }
}

/** How others have made a signature */
export type UsedAlgorithm =
  | { name: "RSASSA-PKCS1-v1_5" | "ECDSA"; hash: AnyHash }
  | { name: "RSA-PSS"; hash: AnyHash; saltLength: number }
  | { name: "Ed25519" };

const RSA = "1.2.840.113549.1.1.1";
/** Also for a key that is only for RSA-PSS */
const RSA_PSS = "1.2.840.113549.1.1.10";
const MASK_GENERATION = "1.2.840.113549.1.1.8";
const EC = "1.2.840.10045.2.1";
const ED25519 = "1.3.101.112";

interface HashInfo {
  /** Its name in certificates and signatures */
  id: string;
  /** Together with RSA, and with ECDSA */
  rsa: string;
  ecdsa: string;
  size: number;
}

const HASHES: Record<AnyHash, HashInfo> = {
  "SHA-1": {
    id: "1.3.14.3.2.26",
    rsa: "1.2.840.113549.1.1.5",
    ecdsa: "1.2.840.10045.4.1",
    size: 20,
  },
  "SHA-256": {
    id: "2.16.840.1.101.3.4.2.1",
    rsa: "1.2.840.113549.1.1.11",
    ecdsa: "1.2.840.10045.4.3.2",
    size: 32,
  },
  "SHA-384": {
    id: "2.16.840.1.101.3.4.2.2",
    rsa: "1.2.840.113549.1.1.12",
    ecdsa: "1.2.840.10045.4.3.3",
    size: 48,
  },
  "SHA-512": {
    id: "2.16.840.1.101.3.4.2.3",
    rsa: "1.2.840.113549.1.1.13",
    ecdsa: "1.2.840.10045.4.3.4",
    size: 64,
  },
};

const HASH_NAMES = ["SHA-1", "SHA-256", "SHA-384", "SHA-512"] as const;

interface Curve {
  name: "P-256" | "P-384" | "P-521";
  hash: HashName;
  /** How many bytes each of the two numbers of a signature has */
  size: number;
}

export const CURVES: Record<string, Curve> = {
  "1.2.840.10045.3.1.7": { name: "P-256", hash: "SHA-256", size: 32 },
  "1.3.132.0.34": { name: "P-384", hash: "SHA-384", size: 48 },
  "1.3.132.0.35": { name: "P-521", hash: "SHA-512", size: 66 },
};

/** The kinds of keys that an algorithm can use, as certificates have them */
export const KEY_TYPES: Record<SignatureAlgorithm["name"], readonly string[]> = {
  "RSASSA-PKCS1-v1_5": [RSA],
  "RSA-PSS": [RSA, RSA_PSS],
  ECDSA: [EC],
  Ed25519: [ED25519],
};

/** RSA keys with fewer bits can be broken, or soon will be (NIST SP 800-131A) */
const MIN_RSA_BITS = 2048;

/** The name of a hash. What comes after it is left out, as RFC 5754 asks for */
export const hashId = (hash: HashName): Uint8Array => sequence(oid(HASHES[hash].id));

/** The hash of the document that goes with a signature. For Ed25519, RFC 8419 says which one. */
export const hashFor = (algorithm: SignatureAlgorithm): HashName =>
  algorithm.name === "Ed25519" ? "SHA-512" : algorithm.hash;

/** What Web Crypto wants to know for a signature */
export const paramsOf = (
  algorithm: SignatureAlgorithm | UsedAlgorithm,
): RsaPssParams | EcdsaParams | Algorithm =>
  algorithm.name === "RSA-PSS"
    ? { saltLength: HASHES[algorithm.hash].size, ...algorithm }
    : algorithm;

/** The curve of a key, from what says of which kind it is (RFC 5480) */
export const curveIn = (id: Asn1): Curve | undefined =>
  id.at(0).oid === EC && id.items[1]?.tag === Tag.oid ? CURVES[id.at(1).oid] : undefined;

/** Say in a signature how it was made. */
export function writeAlgorithm(algorithm: SignatureAlgorithm): Uint8Array {
  switch (algorithm.name) {
    case "RSASSA-PKCS1-v1_5":
      return sequence(oid(RSA), NULL);
    case "ECDSA":
      return sequence(oid(HASHES[algorithm.hash].ecdsa));
    case "Ed25519":
      return sequence(oid(ED25519));
    case "RSA-PSS": {
      const { id, size } = HASHES[algorithm.hash];
      const hash = sequence(oid(id), NULL);

      return sequence(
        oid(RSA_PSS),
        sequence(
          tagged(0, hash),
          tagged(1, sequence(oid(MASK_GENERATION), hash)),
          tagged(2, integer(size)),
        ),
      );
    }
  }
}

/**
 * Which hash is meant. Undefined for those that the platform does not have. Some programs name the
 * whole signature here, which has the hash in it.
 */
export const readHash = (id: Asn1): AnyHash | undefined =>
  HASH_NAMES.find(name => Object.values(HASHES[name]).includes(id.at(0).oid));

/**
 * How a signature was made. Undefined if the platform cannot do that.
 *
 * @param hash That of the document, which some algorithms do not repeat
 */
export function readAlgorithm(id: Asn1, hash: AnyHash | undefined): UsedAlgorithm | undefined {
  const type = id.at(0).oid;

  if (type === ED25519) {
    return { name: "Ed25519" };
  }

  if (type === RSA_PSS) {
    return readPss(id.items[1]);
  }

  const rsa = type === RSA ? hash : HASH_NAMES.find(name => HASHES[name].rsa === type);

  if (rsa) {
    return { name: "RSASSA-PKCS1-v1_5", hash: rsa };
  }

  const ecdsa = type === EC ? hash : HASH_NAMES.find(name => HASHES[name].ecdsa === type);

  return ecdsa && { name: "ECDSA", hash: ecdsa };
}

/** The parameters of RSA-PSS (RFC 4055, 3.1). What is left out is SHA-1, and 20 for the salt */
function readPss(params: Asn1 | undefined): UsedAlgorithm | undefined {
  const [hash, mask, salt] = [0, 1, 2].map(number => params?.tagged(number)?.at(0));
  const name = hash ? readHash(hash) : "SHA-1";
  const maskName = mask ? readHash(mask.at(1)) : "SHA-1";

  // Web Crypto knows only one hash for both
  return name && name === maskName
    ? { name: "RSA-PSS", hash: name, saltLength: salt?.integer ?? HASHES["SHA-1"].size }
    : undefined;
}

/** Whether someone could make another document or key that the signature fits as well. */
export function isWeak(publicKey: Asn1, algorithm: UsedAlgorithm): boolean {
  if ("hash" in algorithm && algorithm.hash === "SHA-1") {
    return true;
  }

  if (!KEY_TYPES["RSA-PSS"].includes(publicKey.at(0).at(0).oid)) {
    return false;
  }

  const modulus = Asn1.read(publicKey.at(1).bits).at(0).content;
  const start = modulus.findIndex(byte => byte !== 0);

  return start < 0 || (modulus.length - start) * 8 < MIN_RSA_BITS;
}

/**
 * Whether a signature was made of these bytes with the key that belongs to a public key. Undefined
 * if the platform does not know this kind of key.
 *
 * @param signature In the format that files have, which is ASN.1 for ECDSA
 */
export async function fitsKey(
  publicKey: Asn1,
  algorithm: SignatureAlgorithm | UsedAlgorithm,
  signature: Uint8Array,
  data: Uint8Array,
): Promise<boolean | undefined> {
  const id = publicKey.at(0);
  const type = id.at(0).oid;
  const curve = curveIn(id);
  let key: CryptoKey;

  if (!KEY_TYPES[algorithm.name].includes(type)) {
    return false;
  }

  try {
    key = await subtle().importKey(
      "spki",
      // Platforms no longer know the name of keys that are only for RSA-PSS
      source(
        type === RSA_PSS
          ? sequence(sequence(oid(RSA), NULL), publicKey.at(1).bytes)
          : publicKey.bytes,
      ),
      algorithm.name === "ECDSA" ? { ...algorithm, namedCurve: curve?.name } : algorithm,
      false,
      ["verify"],
    );
  } catch {
    return undefined;
  }

  const made = curve ? joinNumbers(signature, curve.size) : signature;

  return (
    made !== undefined && subtle().verify(paramsOf(algorithm), key, source(made), source(data))
  );
}

/** Web Crypto has the two numbers of ECDSA one after the other, and files have them in ASN.1. */
export function toFileFormat(signature: Uint8Array, { size }: Curve): Uint8Array {
  return signature.length === size * 2
    ? sequence(integer(signature.subarray(0, size)), integer(signature.subarray(size)))
    : signature;
}

/** The two numbers, each with as many bytes as the curve needs. Undefined if that is impossible */
function joinNumbers(signature: Uint8Array, size: number): Uint8Array | undefined {
  try {
    const numbers = [0, 1].map(i => {
      const { content } = Asn1.read(signature).at(i);

      return content.subarray(Math.max(0, content.length - size), content.length);
    });

    return concat(numbers.flatMap(number => [new Uint8Array(size - number.length), number]));
  } catch (error) {
    if (error instanceof PdfError) {
      return undefined;
    }

    throw error;
  }
}
