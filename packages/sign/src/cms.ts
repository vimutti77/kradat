/** Writes signatures as PDF files have them: CMS (RFC 5652) with the additions of CAdES. */

import { Asn1, encode, integer, NULL, octetString, oid, sequence, setOf, tagged } from "./asn1";
import { HASH_SIZES, type SignatureAlgorithm, type Signer } from "./signer";
import { digest, type HashName } from "./web-crypto";

const SIGNED_DATA = oid("1.2.840.113549.1.7.2");
const DATA = oid("1.2.840.113549.1.7.1");

const CONTENT_TYPE = oid("1.2.840.113549.1.9.3");
const MESSAGE_DIGEST = oid("1.2.840.113549.1.9.4");
const SIGNING_CERTIFICATE = oid("1.2.840.113549.1.9.16.2.47");
const TIMESTAMP = oid("1.2.840.113549.1.9.16.2.14");

const RSA = oid("1.2.840.113549.1.1.1");
const RSA_PSS = oid("1.2.840.113549.1.1.10");
const MASK_GENERATION = oid("1.2.840.113549.1.1.8");
const ED25519 = oid("1.3.101.112");

const HASHES: Record<HashName, Uint8Array> = {
  "SHA-256": oid("2.16.840.1.101.3.4.2.1"),
  "SHA-384": oid("2.16.840.1.101.3.4.2.2"),
  "SHA-512": oid("2.16.840.1.101.3.4.2.3"),
};

const ECDSA: Record<HashName, Uint8Array> = {
  "SHA-256": oid("1.2.840.10045.4.3.2"),
  "SHA-384": oid("1.2.840.10045.4.3.3"),
  "SHA-512": oid("1.2.840.10045.4.3.4"),
};

/** The hash of the document that goes with a signature. For Ed25519, RFC 8419 says which one. */
export const hashFor = (algorithm: SignatureAlgorithm): HashName =>
  algorithm.name === "Ed25519" ? "SHA-512" : algorithm.hash;

/** The name of a hash. What comes after it is left out, as RFC 5754 asks for */
export const hashId = (hash: HashName): Uint8Array => sequence(HASHES[hash]);

function algorithmId(algorithm: SignatureAlgorithm): Uint8Array {
  switch (algorithm.name) {
    case "RSASSA-PKCS1-v1_5":
      return sequence(RSA, NULL);
    case "ECDSA":
      return sequence(ECDSA[algorithm.hash]);
    case "Ed25519":
      return sequence(ED25519);
    case "RSA-PSS": {
      const hash = sequence(HASHES[algorithm.hash], NULL);

      return sequence(
        RSA_PSS,
        sequence(
          tagged(0, hash),
          tagged(1, sequence(MASK_GENERATION, hash)),
          tagged(2, integer(HASH_SIZES[algorithm.hash])),
        ),
      );
    }
  }
}

const attribute = (type: Uint8Array, value: Uint8Array): Uint8Array => sequence(type, setOf(value));

/** Say in another way what a value is, without changing it */
const retagged = (tag: number, value: Uint8Array): Uint8Array =>
  encode(tag, Asn1.read(value).content);

/**
 * What is really signed: the hash of the document, and which certificate belongs to it, so that
 * nobody can put in another one with the same key (RFC 5652, 5.3 and RFC 5035). The time is not
 * here, because PDF files have it next to the signature (ETSI EN 319 142-1, 6.3).
 */
export async function signedAttributes(data: Uint8Array, signer: Signer): Promise<Uint8Array> {
  const hash = hashFor(signer.algorithm);
  const [certificate] = signer.certificates;
  const [document, own] = await Promise.all([digest(hash, data), digest(hash, certificate.bytes)]);
  // SHA-256 is what is meant if there is nothing, and must be left out then
  const id = hash === "SHA-256" ? [octetString(own)] : [hashId(hash), octetString(own)];

  return setOf(
    attribute(CONTENT_TYPE, DATA),
    attribute(MESSAGE_DIGEST, octetString(document)),
    attribute(SIGNING_CERTIFICATE, sequence(sequence(sequence(...id)))),
  );
}

export interface SignatureParts {
  signer: Signer;
  /** What `signedAttributes()` has made, and the signature for it */
  attributes: Uint8Array;
  signature: Uint8Array;
  timestamp?: Uint8Array;
}

export function signedData({
  signer: { algorithm, certificates },
  attributes,
  signature,
  timestamp,
}: SignatureParts): Uint8Array {
  const [own] = certificates;
  const hash = hashId(hashFor(algorithm));

  return sequence(
    SIGNED_DATA,
    tagged(
      0,
      sequence(
        integer(1),
        setOf(hash),
        // Of the document there is only the hash
        sequence(DATA),
        retagged(0xa0, setOf(...certificates.map(({ bytes }) => bytes))),
        setOf(
          sequence(
            integer(1),
            sequence(own.issuer, own.serial),
            hash,
            retagged(0xa0, attributes),
            algorithmId(algorithm),
            octetString(signature),
            ...(timestamp ? [tagged(1, attribute(TIMESTAMP, timestamp))] : []),
          ),
        ),
      ),
    ),
  );
}
