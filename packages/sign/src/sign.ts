import { type AllowedChanges, type PdfDocument, PdfError, PdfName, PdfString } from "kradat";

import { curveIn, fitsKey, KEY_TYPES, toFileFormat } from "./algorithms";
import { signedAttributes, signedData } from "./cms";
import { addToStore } from "./document-store";
import { collectEvidence } from "./long-term";
import type { SendRequest } from "./online";
import type { Evidence } from "./revocation";
import { checkTimestamp } from "./signed-data";
import type { Signer } from "./signer";
import { requestTimestamp, TIMESTAMP_SIZE, type TimestampSource } from "./timestamp";
import { source } from "./web-crypto";

export interface SignOptions {
  /** Who signs, such as what `readP12()` gives */
  signer: Signer;
  /**
   * The name of the field to sign. If there is none with the name, it is added, but cannot be
   * seen. Defaults to a new name.
   */
  field?: string;
  /** Why it is signed */
  reason?: string;
  /** Where it is signed, such as a city */
  location?: string;
  /** How to reach the one who signs, such as a phone number */
  contact?: string;
  /** When it is signed, as the computer knows it. Defaults to now */
  date?: Date;
  /**
   * Let a server confirm the date, which nobody can change then: its address, or a function that
   * asks it. Without it, only `date` says when it was signed
   */
  timestamp?: TimestampSource;
  /**
   * Put everything into the file that is needed to check the signature years later: ask authorities
   * if the certificates were revoked, and keep their answers. Needs a `timestamp`. A function sends
   * the requests in another way than `fetch()`, such as over a server of yours
   */
  longTerm?: boolean | SendRequest;
  /**
   * Certify the document: say for all later versions of it which changes are allowed. Only the
   * first signature can do that. `forms` is filling in and signing, `comments` is that as well.
   * Without it, the signature does not say anything about changes
   */
  allowedChanges?: AllowedChanges;
}

/**
 * Sign a document. Gives the signed file, as `pdf.save()` does. The document goes on from there, so
 * more signatures and later changes keep this one valid.
 *
 * @param pdf The document, with all changes that belong to it
 */
export async function sign(
  pdf: PdfDocument,
  options: SignOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  const { signer, field, allowedChanges, timestamp, date = new Date(), longTerm = false } = options;
  const send = longTerm === true ? fetch : longTerm;
  const evidence: Evidence = { certificates: [], proofs: [] };
  const [certificate] = signer.certificates;
  const text = (value: string | undefined) =>
    value === undefined ? undefined : PdfString.ofText(value);

  if (!certificate) {
    throw new PdfError("invalid-use", "A signature needs the certificate of its key");
  }

  if (!KEY_TYPES[signer.algorithm.name].includes(certificate.publicKey.at(0).at(0).oid)) {
    throw new PdfError(
      "invalid-use",
      `The certificate of "${certificate.name}" is not for a key for ${signer.algorithm.name}`,
    );
  }

  if (send && timestamp === undefined) {
    // Nobody could tell later if it was made before the certificate has expired, or was revoked
    throw new PdfError("invalid-use", "A signature for a long term needs a timestamp");
  }

  // Everything but the signature itself has the same size each time, and that is never larger
  // than the key of the certificate and what is around it
  const sample = signedData({
    signer,
    attributes: await signedAttributes(new Uint8Array(0), signer),
    signature: new Uint8Array(certificate.publicKey.bytes.length + 64),
  });

  const file = await pdf.saveSigned(
    {
      field,
      allowedChanges,
      size: sample.length + (timestamp === undefined ? 0 : TIMESTAMP_SIZE),
      entries: {
        Filter: PdfName.of("Adobe.PPKLite"),
        SubFilter: PdfName.of("ETSI.CAdES.detached"),
        M: PdfString.ofDate(date),
        Name: text(certificate.name),
        Reason: text(options.reason),
        Location: text(options.location),
        ContactInfo: text(options.contact),
      },
    },
    async data => {
      const attributes = await signedAttributes(data, signer);
      const signature = await makeSignature(attributes, signer);
      const token =
        timestamp === undefined ? undefined : await requestTimestamp(signature, timestamp);

      // If something is missing, the document stays as it was, without a signature
      if (send && token) {
        const { certificate: server, certificates } = await checkTimestamp(token, signature);

        if (!server) {
          throw new PdfError("network", "The timestamp server has not sent its certificate");
        }

        for (const [own, known] of [
          [certificate, signer.certificates],
          [server, certificates],
        ] as const) {
          const found = await collectEvidence(own, known, send);

          evidence.certificates.push(...found.certificates);
          evidence.proofs.push(...found.proofs);
        }
      }

      return signedData({ signer, attributes, signature, timestamp: token });
    },
  );

  if (!send) {
    return file;
  }

  // It is not a part of what was signed, and is behind it
  addToStore(pdf, evidence);

  return pdf.save({ incremental: true });
}

/** Sign, and see if the signature is good. Others would only find out when they open the file. */
async function makeSignature(data: Uint8Array, signer: Signer): Promise<Uint8Array> {
  const { publicKey, name } = signer.certificates[0];
  const made = await signer.sign(source(data));
  const curve = curveIn(publicKey.at(0));
  const signature = curve ? toFileFormat(made, curve) : made;

  // A service or a device can know a kind of key that the platform does not. Then nobody can tell
  if ((await fitsKey(publicKey, signer.algorithm, signature, data)) === false) {
    throw new PdfError(
      "invalid-use",
      `The signature does not fit the certificate of "${name}". It is that of another key, or ` +
        "something else was signed, such as a hash of the bytes",
    );
  }

  return signature;
}
