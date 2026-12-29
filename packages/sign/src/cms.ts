/** Writes signatures as PDF files have them: CMS (RFC 5652) with the additions of CAdES. */

import { hashFor, hashId, writeAlgorithm } from "./algorithms";
import { Asn1, encode, integer, octetString, oid, sequence, setOf, tagged } from "./asn1";
import type { Signer } from "./signer";
import { digest } from "./web-crypto";

/** What contents and attributes are called */
export const Id = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5",
  timestampInfo: "1.2.840.113549.1.9.16.1.4",
  /** Which certificate belongs to the signature. The old one is always with SHA-1 */
  oldSigningCertificate: "1.2.840.113549.1.9.16.2.12",
  signingCertificate: "1.2.840.113549.1.9.16.2.47",
  timestamp: "1.2.840.113549.1.9.16.2.14",
  /** What authorities have said about the certificates */
  revocations: "1.2.840.113583.1.1.8",
} as const;

const attribute = (type: string, value: Uint8Array): Uint8Array =>
  sequence(oid(type), setOf(value));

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
    attribute(Id.contentType, oid(Id.data)),
    attribute(Id.messageDigest, octetString(document)),
    attribute(Id.signingCertificate, sequence(sequence(sequence(...id)))),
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
    oid(Id.signedData),
    tagged(
      0,
      sequence(
        integer(1),
        setOf(hash),
        // Of the document there is only the hash
        sequence(oid(Id.data)),
        retagged(0xa0, setOf(...certificates.map(({ bytes }) => bytes))),
        setOf(
          sequence(
            integer(1),
            sequence(own.issuer, own.serial),
            hash,
            retagged(0xa0, attributes),
            writeAlgorithm(algorithm),
            octetString(signature),
            ...(timestamp ? [tagged(1, attribute(Id.timestamp, timestamp))] : []),
          ),
        ),
      ),
    ),
  );
}
