import { PdfError } from "kradat";

import { Asn1 } from "./asn1";
import type { Certificate } from "./certificate";
import { type HashName, source, subtle } from "./web-crypto";

/** How a signature is made, with the names of Web Crypto. */
export type SignatureAlgorithm =
  | { name: "RSASSA-PKCS1-v1_5" | "RSA-PSS" | "ECDSA"; hash: HashName }
  /** Few programs for PDF files know it yet */
  | { name: "Ed25519" };

/**
 * Who signs: a certificate, and something that can use its key. Make one of your own if the key is
 * in a service or a device that does not give it away.
 */
export interface Signer {
  /** The certificate of the key comes first, and after it those that vouch for it */
  readonly certificates: readonly Certificate[];
  readonly algorithm: SignatureAlgorithm;
  /**
   * Sign bytes. They are not a hash yet, so take one first if the service or the device wants that.
   * For ECDSA, both usual formats of a signature are fine.
   */
  sign(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
}

const RSA_KEY = "1.2.840.113549.1.1.1";
/** For a key that is only for RSA-PSS */
const RSA_PSS_KEY = "1.2.840.113549.1.1.10";
const EC_KEY = "1.2.840.10045.2.1";
const ED25519_KEY = "1.3.101.112";

interface Curve {
  name: "P-256" | "P-384" | "P-521";
  hash: HashName;
  /** How many bytes each of the two numbers of a signature has */
  size: number;
}

const CURVES: Record<string, Curve> = {
  "1.2.840.10045.3.1.7": { name: "P-256", hash: "SHA-256", size: 32 },
  "1.3.132.0.34": { name: "P-384", hash: "SHA-384", size: 48 },
  "1.3.132.0.35": { name: "P-521", hash: "SHA-512", size: 66 },
};

/** The kinds of keys in certificates that an algorithm can use */
export const KEY_TYPES: Record<SignatureAlgorithm["name"], readonly string[]> = {
  "RSASSA-PKCS1-v1_5": [RSA_KEY],
  "RSA-PSS": [RSA_KEY, RSA_PSS_KEY],
  ECDSA: [EC_KEY],
  Ed25519: [ED25519_KEY],
};

export interface SignerOptions {
  /**
   * The key from `crypto.subtle`, which does not have to be exportable, or its bytes in the format
   * PKCS #8
   */
  key: CryptoKey | Uint8Array;
  /** The certificate of the key first, and after it those that vouch for it */
  certificates: readonly Certificate[];
}

/** Sign with a key and its certificate. */
export async function createSigner({ key, certificates }: SignerOptions): Promise<Signer> {
  if (certificates.length === 0) {
    throw new PdfError("invalid-use", "A signature needs the certificate of its key");
  }

  const known = key instanceof Uint8Array ? await importKey(key) : key;
  const algorithm = algorithmOf(known);

  return {
    certificates,
    algorithm,
    sign: async data => new Uint8Array(await subtle().sign(paramsOf(algorithm), known, data)),
  };
}

/** What Web Crypto wants to know for a signature */
export function paramsOf(algorithm: SignatureAlgorithm): RsaPssParams | EcdsaParams | Algorithm {
  return algorithm.name === "RSA-PSS"
    ? { name: algorithm.name, saltLength: HASH_SIZES[algorithm.hash] }
    : algorithm;
}

export const HASH_SIZES: Record<HashName, number> = { "SHA-256": 32, "SHA-384": 48, "SHA-512": 64 };
const HASH_NAMES = ["SHA-256", "SHA-384", "SHA-512"] as const;

async function importKey(bytes: Uint8Array): Promise<CryptoKey> {
  const id = Asn1.read(bytes).at(1);
  const type = id.at(0).oid;
  const curve = type === EC_KEY ? curveIn(id) : undefined;
  const algorithm =
    type === RSA_KEY
      ? { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }
      : curve
        ? { name: "ECDSA", namedCurve: curve.name }
        : type === ED25519_KEY
          ? { name: "Ed25519" }
          : undefined;

  if (!algorithm) {
    throw new PdfError("unsupported", `This kind of key cannot sign here (${type})`);
  }

  return subtle().importKey("pkcs8", source(bytes), algorithm, false, ["sign"]);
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

  throw new PdfError("unsupported", `A key for ${name} cannot sign here`);
}

/** The curve of a key, from what says of which kind it is (RFC 5480) */
export const curveIn = (id: Asn1): Curve | undefined =>
  id.at(0).oid === EC_KEY && id.items[1]?.tag === 0x06 ? CURVES[id.at(1).oid] : undefined;
