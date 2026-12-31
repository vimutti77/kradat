import type { PdfDocument } from "../document/document";
import { savePdf, type SavePdfOptions } from "../document/save";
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

export interface SignOptions extends SavePdfOptions {
  /**
   * The name of the field to sign. If the document has no field with this name, Kradat adds one
   * that is not visible. Defaults to a new name.
   */
  field?: string;
  /** The reason for signing. Without it, the signature does not contain one */
  reason?: string;
  /** The place of signing, such as a city. Without it, the signature does not contain one */
  location?: string;
  /**
   * How to contact the signer, such as a phone number. Without it, the signature does not contain
   * this
   */
  contact?: string;
  /** The date of the signature. Defaults to now, according to the clock of the computer */
  date?: Date;
  /**
   * The timestamp server that confirms the date, so that nobody can change it: its address, or a
   * function that asks it. Without it, only `date` says when the document was signed
   */
  timestamp?: TimestampSource;
  /**
   * How much the signature proves, and for how long. For `B-LT` and `B-LTA`, Kradat asks the
   * authorities whether the certificates were revoked, and stores the answers in the file. Others
   * can then check the signature even after the certificates have expired. All levels except `B-B`
   * need a `timestamp`. Defaults to `B-T` with a `timestamp`, and to `B-B` without
   */
  level?: SignatureLevel;
  /**
   * Sends the requests to authorities and to the timestamp server, for example through your own
   * server, because web pages cannot reach most of them. Defaults to `fetch()`
   */
  fetch?: SendRequest;
  /**
   * Certify the document, which sets the changes that are allowed in all later versions. Only the
   * first signature can do this. `forms` allows filling in the form and signing, and `comments`
   * also allows comments. Without it, the signature does not say which changes are allowed
   */
  allowedChanges?: AllowedChanges;
}

const LEVELS: readonly SignatureLevel[] = ["B-B", "B-T", "B-LT", "B-LTA"];

/**
 * Sign a document. Returns the signed file, like `savePdf()`. You can continue with the same
 * document: later changes and signatures are added at the end of the signed file, so this signature
 * stays intact. Whether such changes are accepted depends on `allowedChanges`, and on the program
 * that checks the signature.
 *
 * @param pdf The document, with all its changes
 * @param signer The signer, such as from `loadP12()`
 * @example
 * const file = await k.sign(pdf, await k.loadP12(p12File, "password"), { reason: "I agree" });
 */
export async function sign(
  pdf: PdfDocument,
  signer: Signer,
  options: SignOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  options = strictOptionsOf(options);

  const { field, allowedChanges, incremental, objectStreams } = options;
  const { timestamp, date = new Date() } = options;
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
      `The certificate of "${certificate.name}" does not belong to a key for ${signer.algorithm.name}`,
    );
  }

  if (!LEVELS.includes(level)) {
    throw new PdfError("invalid-use", `There is no level "${level}" for signatures`);
  }

  if ((level === "B-B") !== (timestamp === undefined)) {
    // Without one, nobody could tell later if it was made before the certificate has expired, or was revoked
    throw new PdfError(
      "invalid-use",
      `A signature of the level ${level} ${level === "B-B" ? "cannot have a" : "needs a"} timestamp`,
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
    { field, allowedChanges, incremental, objectStreams },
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
      `The signature does not match the certificate of "${name}". It was made with another key, or for ` +
        "something else, such as a hash of the bytes",
    );
  }

  return signature;
}
