import type { PdfDocument } from "../document/document";
import { savePdf } from "../document/save";
import { type AllowedChanges, saveSignedPdf } from "../document/save-signed";
import { plainBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { strictOptionsOf } from "../syntax/options";
import { PdfName, PdfString } from "../syntax/values";
import { checkAlgorithm, curveIn, fitsKey, KEY_TYPES, toFileFormat } from "./algorithms";
import { signedAttributes, signedData } from "./cms";
import { addToStore } from "./document-store";
import {
  addProtectedTimestamp,
  collectEvidence,
  evidenceForTimestamp,
  type SignatureLevel,
} from "./long-term";
import type { SendRequest } from "./online";
import type { Evidence } from "./revocation";
import { checkCertificates, type Signer } from "./signer";
import { requestTimestamp, TIMESTAMP_SIZE, type TimestampSource } from "./timestamp";
import { source } from "./web-crypto";

export interface SignOptions {
  /**
   * The name of the field to sign. If there is none with the name, it is added, but cannot be
   * seen. Defaults to a new name.
   */
  field?: string;
  /** Why it is signed. Without it, the signature does not say it */
  reason?: string;
  /** Where it is signed, such as a city. Without it, the signature does not say it */
  location?: string;
  /** How to reach the one who signs, such as a phone number. Without it, the signature does not say it */
  contact?: string;
  /** When it is signed, as the computer knows it. Defaults to now */
  date?: Date;
  /**
   * Let a server confirm the date, which nobody can change then: its address, or a function that
   * asks it. Without it, only `date` says when it was signed
   */
  timestamp?: TimestampSource;
  /**
   * How much the signature proves, and for how long. `B-LT` and `B-LTA` ask authorities if the
   * certificates were revoked, and keep the answers in the file, so that others can still check it
   * after the certificates have expired. All but `B-B` need a `timestamp`. Defaults to `B-T` with a
   * `timestamp`, and to `B-B` without
   */
  level?: SignatureLevel;
  /**
   * How to send requests to authorities and to the timestamp server, for example over a server of
   * yours: a page in a browser cannot reach most of them. Defaults to `fetch()`
   */
  fetch?: SendRequest;
  /**
   * Certify the document: say for all later versions of it which changes are allowed. Only the
   * first signature can do that. `forms` is filling in and signing, `comments` is that as well.
   * Without it, the signature does not say anything about changes
   */
  allowedChanges?: AllowedChanges;
}

const LEVELS: readonly SignatureLevel[] = ["B-B", "B-T", "B-LT", "B-LTA"];

/**
 * Sign a document. Gives the signed file, as `savePdf()` does. The document goes on from there, so that later changes and
 * more signatures are written behind this one, and leave what it was made for as it is. Whether they are fine is up to
 * `allowedChanges`, and to whoever checks it.
 *
 * @param pdf The document, with all changes that belong to it
 * @param signer Who signs, such as what `loadP12()` gives
 *
 * @example
 * const file = await k.sign(pdf, await k.loadP12(p12File, "password"), { reason: "I agree" });
 */
export async function sign(
  pdf: PdfDocument,
  signer: Signer,
  options: SignOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  options = strictOptionsOf(options);

  const { field, allowedChanges, timestamp, date = new Date() } = options;
  const { level = timestamp === undefined ? "B-B" : "B-T", fetch: send = fetch } = options;
  const isLongTerm = level === "B-LT" || level === "B-LTA";
  const evidence: Evidence[] = [];

  checkCertificates(signer.certificates);
  checkAlgorithm(signer.algorithm);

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

  if (!LEVELS.includes(level)) {
    throw new PdfError("invalid-use", `There is no level "${level}" for signatures`);
  }

  if ((level === "B-B") !== (timestamp === undefined)) {
    // Without one, nobody could tell later if it was made before the certificate has expired, or was revoked
    throw new PdfError(
      "invalid-use",
      `A signature of the level ${level} ${level === "B-B" ? "has no" : "needs a"} timestamp`,
    );
  }

  // Everything but the signature itself has the same size each time, and that is never larger
  // than the key of the certificate and what is around it
  const sample = signedData({
    signer,
    attributes: await signedAttributes(new Uint8Array(0), signer),
    signature: new Uint8Array(certificate.publicKey.bytes.length + 64),
  });

  const file = await saveSignedPdf(
    pdf,
    {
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
      sign: async data => {
        const attributes = await signedAttributes(data, signer);
        const signature = await makeSignature(attributes, signer);
        const token =
          timestamp === undefined ? undefined : await requestTimestamp(signature, timestamp, send);

        // If something is missing, the document stays as it was, without a signature
        if (isLongTerm && token) {
          evidence.push(
            await collectEvidence(certificate, signer.certificates, send),
            await evidenceForTimestamp(token, signature, send),
          );
        }

        return signedData({ signer, attributes, signature, timestamp: token });
      },
    },
    { field, allowedChanges },
  );

  if (!isLongTerm || timestamp === undefined) {
    return file;
  }

  // It is not a part of what was signed, and is behind it
  addToStore(pdf, evidence);

  if (level === "B-LT") {
    return savePdf(pdf, { incremental: true });
  }

  try {
    return await addProtectedTimestamp(pdf, timestamp, send);
  } catch (error) {
    // The document cannot go back to what it was before. So nobody should think that it is not signed
    throw error instanceof PdfError
      ? new PdfError(
          error.code,
          `The document is signed, but the timestamp for all of it is missing: ${error.message}`,
          { cause: error },
        )
      : error;
  }
}

/** Sign, and see if the signature is good. Others would only find out when they open the file. */
async function makeSignature(data: Uint8Array, signer: Signer): Promise<Uint8Array> {
  const { publicKey, name } = signer.certificates[0];
  const made = plainBytes(await signer.sign(source(data)));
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
