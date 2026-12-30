import { plainBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { needKind } from "../syntax/options";
import { curveIn, CURVES, KEY_TYPES, paramsOf, type SignatureAlgorithm } from "./algorithms";
import { Asn1 } from "./asn1";
import type { Certificate } from "./certificate";
import { source, subtle } from "./web-crypto";

/**
 * Who signs: a certificate, and something that can use its key. Make one of your own if the key is
 * in a service or a device that does not give it away.
 */
export interface Signer {
  /**
   * The certificate of the key comes first, and then the certificates of the authorities above it
   */
  readonly certificates: readonly Certificate[];
  /** The algorithm of the signature, with the names of Web Crypto */
  readonly algorithm: SignatureAlgorithm;
  /**
   * Sign the bytes. They are not hashed yet, so hash them first if the service or the device
   * expects a hash. For ECDSA, both common signature formats work.
   */
  sign(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array | ArrayBuffer>;
}

/** A key, and its certificate */
export interface CertifiedKey {
  /**
   * The key from `crypto.subtle`, which does not have to be exportable, or its bytes in the format
   * PKCS #8
   */
  key: CryptoKey | Uint8Array | ArrayBuffer;
  /** The certificate of the key first, and then the certificates of the authorities above it */
  certificates: readonly Certificate[];
}

/** Without TypeScript, it can be anything. */
export function checkCertificates(certificates: readonly Certificate[]): void {
  needKind(certificates, "list", "certificates");
  certificates.forEach(certificate => needKind(certificate, "object", "certificate"));
}

/** Create a signer from a key and its certificate */
export async function createSigner({ key, certificates }: CertifiedKey): Promise<Signer> {
  // What is neither is an error of `plainBytes()`, which does not repeat a key that is given as a text
  const known = isCryptoKey(key) ? key : await importKey(plainBytes(key));

  checkCertificates(certificates);

  if (certificates.length === 0) {
    throw new PdfError("invalid-use", "A signature needs the certificate of its key");
  }

  const algorithm = algorithmOf(known);

  return {
    certificates,
    algorithm,
    sign: async data => new Uint8Array(await subtle().sign(paramsOf(algorithm), known, data)),
  };
}

/** By what it has, because a key from another window is no instance of the type here. */
const isCryptoKey = (key: unknown): key is CryptoKey => Object(key).algorithm !== undefined;

const HASH_NAMES = ["SHA-256", "SHA-384", "SHA-512"] as const;

async function importKey(bytes: Uint8Array): Promise<CryptoKey> {
  const id = Asn1.read(bytes).at(1);
  const type = id.at(0).oid;
  const curve = curveIn(id);
  const algorithm = KEY_TYPES["RSASSA-PKCS1-v1_5"].includes(type)
    ? { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }
    : curve
      ? { name: "ECDSA", namedCurve: curve.name }
      : KEY_TYPES.Ed25519.includes(type)
        ? { name: "Ed25519" }
        : undefined;

  if (!algorithm) {
    throw new PdfError("unsupported", `Kradat cannot sign with this type of key (${type})`);
  }

  try {
    return await subtle().importKey("pkcs8", source(bytes), algorithm, false, ["sign"]);
  } catch (cause) {
    // Each platform has errors of its own for this
    throw new PdfError("invalid-file", "The key is damaged", { cause });
  }
}

function algorithmOf({ algorithm }: CryptoKey): SignatureAlgorithm {
  const { name } = algorithm;

  if (name === "Ed25519") {
    return { name };
  }

  if (name === "ECDSA" && "namedCurve" in algorithm) {
    const curve = Object.values(CURVES).find(({ name }) => name === algorithm.namedCurve);

    if (curve) {
      return { name, hash: curve.hash };
    }
  }

  if ((name === "RSASSA-PKCS1-v1_5" || name === "RSA-PSS") && "hash" in algorithm) {
    const used = Object(algorithm.hash).name;
    const hash = HASH_NAMES.find(known => known === used);

    if (hash) {
      return { name, hash };
    }

    // SHA-1, which can be forged
    throw new PdfError("unsupported", `Signatures with ${used} are not safe`);
  }

  throw new PdfError("unsupported", `Kradat cannot sign with a key for ${name}`);
}
