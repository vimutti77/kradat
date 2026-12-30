/** Reads signatures in the format CMS (RFC 5652), and sees if they fit what they are for. */

import { PdfError } from "../syntax/errors";
import { fitsKey, isWeak, readAlgorithm, readHash } from "./algorithms";
import { Asn1, encode, sameBytes, Tag } from "./asn1";
import { type Certificate, certificatesIn } from "./certificate";
import { Id } from "./cms";
import type { Proof } from "./revocation";
import { digest } from "./web-crypto";

/** Why a signature says nothing about a document. */
export type SignatureProblem =
  /** It cannot be read, or is not for the whole document */
  | "damaged"
  /** The bytes that were signed have changed */
  | "changed"
  /** It was not made with the key of the certificate that comes with it */
  | "wrong-certificate"
  /** Something was changed after it that the signature does not allow, see `laterChanges` */
  | "later-changes"
  /** It uses SHA-1 or a short RSA key, so that others could make one that looks the same */
  | "weak"
  /** The platform does not know how it was made, so nobody can tell */
  | "unsupported";

/** What was found out about a signature. */
export interface CheckedData {
  problems: Set<SignatureProblem>;
  /** The certificate of the one who has signed */
  certificate?: Certificate;
  /** Those that came with the signature, its own first */
  certificates: Certificate[];
  /** What authorities have said about them, if that came with the signature */
  proofs: Proof[];
  /** What is inside of the signature. Of a document, there is only the hash */
  content?: { type: string; bytes: Uint8Array };
  /** When it was made, says who has made it */
  date?: Date;
  /** The signature itself, which a timestamp is for */
  signature?: Uint8Array;
  timestamp?: Uint8Array;
}

/** Something that was signed by one person */
interface SignerInfo {
  signer: Asn1;
  hash: Asn1;
  /** What is really signed. If it is missing, that is the content */
  attributes?: Asn1;
  algorithm: Asn1;
  signature: Uint8Array;
  unsigned?: Asn1;
}

/**
 * Check a signature.
 *
 * @param data What it is for. If it is left out, that is what is inside of the signature
 */
export const checkSignedData = (bytes: Uint8Array, data?: Uint8Array): Promise<CheckedData> =>
  readSignature(checked => check(checked, bytes, data));

/** Check a timestamp: a signature of a server for the hash of some bytes, and a date (RFC 3161). */
export async function checkTimestamp(bytes: Uint8Array, data: Uint8Array): Promise<CheckedData> {
  const checked = await checkSignedData(bytes);

  return readSignature(async ({ problems }) => {
    if (checked.content?.type !== Id.timestampInfo) {
      problems.add("damaged");

      return;
    }

    const info = Asn1.read(checked.content.bytes);
    const imprint = info.at(2);
    const hash = readHash(imprint.at(0));

    checked.date = info.at(4).date;

    if (!hash) {
      problems.add("unsupported");
    } else if (!sameBytes(await digest(hash, data), imprint.at(1).octets)) {
      problems.add("changed");
    }

    if (hash === "SHA-1") {
      problems.add("weak");
    }
  }, checked);
}

/** Read something that others have made, which can be damaged. */
export async function readSignature(
  read: (checked: CheckedData) => Promise<void>,
  checked: CheckedData = { problems: new Set(), certificates: [], proofs: [] },
): Promise<CheckedData> {
  try {
    await read(checked);
  } catch (error) {
    if (!(error instanceof PdfError) || error.code !== "invalid-file") {
      throw error;
    }

    checked.problems.add("damaged");
  }

  return checked;
}

async function check(
  checked: CheckedData,
  bytes: Uint8Array,
  given: Uint8Array | undefined,
): Promise<void> {
  const { problems } = checked;
  const message = Asn1.read(bytes);

  if (message.at(0).oid !== Id.signedData) {
    problems.add("damaged");

    return;
  }

  const signedData = message.at(1).at(0);
  const inner = signedData.at(2);
  const type = inner.at(0).oid;
  const content = inner.items[1]?.at(0).octets;
  const signers = signedData.at(signedData.items.length - 1).items;

  checked.content = content && { type, bytes: content };
  checked.certificates = readAll(signedData.tagged(0));

  const data = given ?? content;

  // Several people sign a document one after the other, not all in one signature (12.8.3.3.1)
  if (signers.length !== 1 || !data) {
    problems.add("damaged");

    return;
  }

  const info = readInfo(signers[0]);
  const { attributes, signature } = info;
  const certificate = findSigner(checked.certificates, info.signer);

  checked.signature = signature;
  checked.date = attributeOf(attributes, Id.signingTime)?.date;
  checked.timestamp = attributeOf(info.unsigned, Id.timestamp)?.bytes;
  checked.proofs = readProofs(attributeOf(attributes, Id.revocations));

  if (!certificate) {
    problems.add("damaged");

    return;
  }

  checked.certificate = certificate;
  checked.certificates = [
    certificate,
    ...checked.certificates.filter(other => other !== certificate),
  ];

  const hash = readHash(info.hash);
  const algorithm = readAlgorithm(info.algorithm, hash);

  if (!hash || !algorithm) {
    problems.add("unsupported");

    return;
  }

  if (attributes) {
    const expected = attributeOf(attributes, Id.messageDigest)?.octets;

    if (attributeOf(attributes, Id.contentType)?.oid !== type || !expected) {
      problems.add("damaged");
    } else if (!sameBytes(await digest(hash, data), expected)) {
      problems.add("changed");
    }

    if (!(await isMeant(certificate, attributes))) {
      problems.add("wrong-certificate");
    }
  }

  const fits = await fitsKey(
    certificate.publicKey,
    algorithm,
    signature,
    // They are signed as a set, and stored as `[0]` (5.4)
    attributes ? encode(Tag.set, attributes.content) : data,
  );

  if (fits === undefined) {
    problems.add("unsupported");
  } else if (!fits) {
    // Without attributes, both look the same, and this is what happens more often
    problems.add(attributes ? "wrong-certificate" : "changed");
  }

  if (hash === "SHA-1" || isWeak(certificate.publicKey, algorithm)) {
    problems.add("weak");
  }
}

function readInfo(info: Asn1): SignerInfo {
  const attributes = info.at(3).tag === 0xa0 ? info.at(3) : undefined;
  const next = attributes ? 4 : 3;

  return {
    signer: info.at(1),
    hash: info.at(2),
    attributes,
    algorithm: info.at(next),
    signature: info.at(next + 1).octets,
    unsigned: info.items[next + 2],
  };
}

/** The value of an attribute, if there is exactly one. */
function attributeOf(attributes: Asn1 | undefined, type: string): Asn1 | undefined {
  const found = attributes?.items.filter(item => item.at(0).oid === type) ?? [];

  return found.length === 1 ? found[0].at(1).items[0] : undefined;
}

/** Adobe Acrobat puts them into the signature (ISO 32000-1, 12.8.3.3.2) */
const readProofs = (value: Asn1 | undefined): Proof[] =>
  (["list", "answer"] as const).flatMap((kind, number) =>
    (value?.tagged(number)?.at(0).items ?? []).map(({ bytes }) => ({ kind, bytes })),
  );

/** The certificates, without those that cannot be read, or are of another kind */
const readAll = (list: Asn1 | undefined): Certificate[] =>
  (list?.items ?? []).flatMap(({ tag, bytes }) =>
    tag === Tag.sequence ? certificatesIn(bytes) : [],
  );

/** The certificates in a file, as authorities have them for others: a single one, or several in a signature without any */
export function certificatesOf(file: Uint8Array): Certificate[] {
  try {
    const all = Asn1.read(file);

    return all.at(0).tag === Tag.oid ? readAll(all.at(1).at(0).tagged(0)) : certificatesIn(file);
  } catch (error) {
    if (error instanceof PdfError) {
      return [];
    }

    throw error;
  }
}

/** Find the certificate that a signature names: by who issued it, or by a hash of its key. */
function findSigner(certificates: readonly Certificate[], signer: Asn1): Certificate | undefined {
  if (signer.tag !== Tag.sequence) {
    return certificates.find(({ keyId }) => keyId && sameBytes(keyId, signer.content));
  }

  const [issuer, number] = [signer.at(0), signer.at(1)];
  const similar = certificates.filter(({ serial }) => sameBytes(serial, number.bytes));

  // Some programs write the name in another way than the certificate. If this is not the right
  // one, the signature does not fit its key
  return similar.find(certificate => sameBytes(certificate.issuer, issuer.bytes)) ?? similar[0];
}

/**
 * Whether the certificate is the one that was signed along with the document. Without that,
 * someone could put in another one that has the same key (RFC 5035).
 */
async function isMeant({ bytes }: Certificate, attributes: Asn1): Promise<boolean> {
  const id = attributeOf(attributes, Id.signingCertificate)?.at(0).at(0);
  const old = attributeOf(attributes, Id.oldSigningCertificate)?.at(0).at(0);

  if (id) {
    const [first] = id.items;
    const hash = first?.tag === Tag.sequence ? readHash(first) : "SHA-256";
    const expected = first?.tag === Tag.sequence ? id.at(1) : id.at(0);

    return hash !== undefined && sameBytes(await digest(hash, bytes), expected.octets);
  }

  return !old || sameBytes(await digest("SHA-1", bytes), old.at(0).octets);
}
