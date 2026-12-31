/** Lets signatures be checked for years, also after certificates have expired (ETSI EN 319 142-1, 5). */

import type { PdfDocument } from "../document/document";
import { loadPdf, type LoadPdfOptions } from "../document/load";
import { savePdf, type SavePdfOptions } from "../document/save";
import { saveSignedPdf, type SignBytes } from "../document/save-signed";
import { copyOfBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { strictOptionsOf } from "../syntax/options";
import { PdfName } from "../syntax/values";
import { type Certificate, isSameCertificate } from "./certificate";
import {
  type CheckSignaturesOptions,
  examine,
  type SignatureCheck,
  type TimestampCheck,
} from "./check-signatures";
import { addToStore } from "./document-store";
import { checkIssuer } from "./issuer";
import { ask, firstOf, issuerUrls, listUrls, type SendRequest } from "./online";
import { type Evidence, isListFor, isNeverRevoked, type Proof } from "./revocation";
import { certificatesOf, checkTimestamp } from "./signed-data";
import { requestTimestamp, TIMESTAMP_SIZE, type TimestampSource } from "./timestamp";

/**
 * How much a signature proves, and for how long: the baseline levels of PAdES (ETSI EN 319 142-1,
 * 6). Each level includes the one before it.
 */
export type SignatureLevel =
  /** Who signed what */
  | "B-B"
  /** A server has confirmed the date */
  | "B-T"
  /**
   * The file contains everything that others need to check the signature after the certificates
   * have expired
   */
  | "B-LT"
  /**
   * A timestamp for the whole document protects all of this. You can add a new one before it
   * expires
   */
  | "B-LTA";

export interface ExtendSignaturesOptions
  extends
    Omit<CheckSignaturesOptions, "checkRevocation" | "trustedCertificates">,
    Pick<LoadPdfOptions, "onWarning"> {
  /**
   * The timestamp for the whole document, which `B-LTA` needs: the address of a server, or a
   * function that asks one. Without it, there is none
   */
  timestamp?: TimestampSource;
  /**
   * The level that the signatures should have. `B-LTA` adds a `timestamp` for the whole document,
   * so that others can check the signatures as long as this timestamp is valid. Defaults to `B-LTA`
   * with a `timestamp`, and to `B-LT` without
   */
  level?: "B-LT" | "B-LTA";
  /**
   * Sends the requests to authorities and to the timestamp server, for example through your own
   * server, because web pages cannot reach most of them. Defaults to `fetch()`
   */
  fetch?: SendRequest;
  /**
   * Gets a warning for each signature that cannot be extended, for example because its certificate
   * is not trusted. Throw the warning to stop. Without it, warnings go to the console
   */
  onWarning?: (warning: PdfError) => void;
}

/** How to write the file. The same as for `savePdf()` */
export type TimestampPdfOptions = SavePdfOptions;

const LONG_TERM: readonly SignatureLevel[] = ["B-LT", "B-LTA"];

/** More than any certificate has above it */
const MAX_ISSUERS = 10;

/**
 * Add a timestamp, which proves that the document existed at this time. Returns the file, like
 * `sign()`.
 *
 * @param pdf The document, with all its changes
 * @param timestamp The address of the server, or a function that asks it
 */
export const timestampPdf = (
  pdf: PdfDocument,
  timestamp: TimestampSource,
  options: TimestampPdfOptions = {},
): Promise<Uint8Array<ArrayBuffer>> =>
  saveTimestamp(pdf, data => requestTimestamp(data, timestamp), options);

const saveTimestamp = (
  pdf: PdfDocument,
  request: SignBytes,
  options?: TimestampPdfOptions,
): Promise<Uint8Array<ArrayBuffer>> =>
  saveSignedPdf(
    pdf,
    {
      size: TIMESTAMP_SIZE,
      entries: {
        Type: PdfName.of("DocTimeStamp"),
        Filter: PdfName.of("Adobe.PPKLite"),
        SubFilter: PdfName.of("ETSI.RFC3161"),
      },
      sign: request,
    },
    options,
  );

/** Add a timestamp for the whole document, and what others need to check that one. */
export async function addProtectedTimestamp(
  pdf: PdfDocument,
  timestamp: TimestampSource,
  send: SendRequest,
  trustedCertificates: readonly Certificate[] = [],
): Promise<Uint8Array<ArrayBuffer>> {
  const evidence: Evidence[] = [];

  await saveTimestamp(pdf, async data => {
    const token = await requestTimestamp(data, timestamp, send);

    evidence.push(await evidenceForTimestamp(token, data, send, trustedCertificates));

    return token;
  });
  addToStore(pdf, evidence);

  return savePdf(pdf, { incremental: true });
}

/**
 * Extend the signatures of a file, so that others can check them for years. Kradat asks the
 * authorities whether the certificates were revoked, and stores the answers in the file. Returns
 * the new file. Signatures that cannot be trusted stay as they are. If this applies to all of them,
 * there is an error.
 *
 * @param file The bytes of the file
 * @param trustedCertificates The certificates that you trust. Kradat only extends signatures that
 * one of them has confirmed
 */
export async function extendSignatures(
  file: Uint8Array | ArrayBuffer,
  trustedCertificates: readonly Certificate[],
  options: ExtendSignaturesOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const {
    timestamp,
    level = timestamp === undefined ? "B-LT" : "B-LTA",
    fetch: send = fetch,
    onWarning = ({ message }: PdfError) => console.warn(`kradat: ${message}`),
    ...others
  } = strictOptionsOf(options);

  if (!LONG_TERM.includes(level)) {
    throw new PdfError("invalid-use", `Signatures cannot be extended to the level "${level}"`);
  }

  if ((level === "B-LT") !== (timestamp === undefined)) {
    throw new PdfError(
      "invalid-use",
      level === "B-LT"
        ? "The level B-LT has no timestamp for the whole document. B-LTA has one"
        : "The level B-LTA needs a timestamp",
    );
  }

  // A copy, because the caller could change the array while this is waiting
  const bytes = copyOfBytes(file);
  const found = new Map<Certificate, Evidence>();
  const checks = await examine(
    bytes,
    { ...others, trustedCertificates, checkRevocation: "online", fetch: send },
    found,
  );
  const evidence: Evidence[] = [];
  const problems: PdfError[] = [];

  if (checks.length === 0) {
    throw new PdfError("invalid-use", "The document has no signatures");
  }

  for (const [i, check] of checks.entries()) {
    const isDated =
      level === "B-LTA" ||
      check.type === "timestamp" ||
      checks.slice(i + 1).some(({ type, isTrusted }) => type === "timestamp" && isTrusted);
    const problem = problemWith(check, isDated);

    if (problem) {
      problems.push(problem);
    } else {
      evidence.push(
        ...[check, check.timestamp].flatMap(
          part => (part?.certificate && found.get(part.certificate)) ?? [],
        ),
      );
    }
  }

  if (problems.length === checks.length) {
    throw problems[0];
  }

  problems.forEach(problem => onWarning(problem));

  const pdf = loadPdf(bytes, options);

  addToStore(pdf, evidence);

  return timestamp === undefined
    ? savePdf(pdf, { incremental: true })
    : addProtectedTimestamp(pdf, timestamp, send, trustedCertificates);
}

/**
 * Why a signature cannot be extended: what cannot be checked now cannot be checked later either, and nobody would
 * notice. Throws if somebody could be asked again.
 *
 * @param isDated Whether another timestamp confirms its date
 */
function problemWith(check: SignatureCheck, isDated: boolean): PdfError | undefined {
  const parts: [string, TimestampCheck | undefined][] = [
    [`The signature "${check.field}"`, check],
    [`The timestamp of "${check.field}"`, check.timestamp],
  ];
  const [[signature]] = parts;

  if (check.trustProblem === "expired") {
    // That can be so because nobody confirms the date, which says more
    parts.reverse();
  }

  for (const [what, part] of parts) {
    // Later changes do not matter for that, and are still seen then
    const problem =
      part?.problems.find(problem => problem !== "later-changes") ?? part?.trustProblem;

    if (problem === "revocation-unknown") {
      throw new PdfError(
        "network",
        `${what} cannot be extended, because no authority confirms that the certificates were not revoked`,
      );
    }

    if (problem) {
      return new PdfError(
        "invalid-use",
        `${what} cannot be extended, because it cannot be trusted (${problem})`,
      );
    }
  }

  return check.timestamp || isDated
    ? undefined
    : new PdfError(
        "invalid-use",
        `${signature} cannot be extended to the level B-LT, because it has no timestamp. B-LTA adds one`,
      );
}

/**
 * What others need to check a timestamp: the certificate of the server, and what authorities say about it.
 *
 * @param trustedCertificates Those that the caller knows. If that of the server is one, nobody has to say anything about it
 */
export async function evidenceForTimestamp(
  token: Uint8Array,
  data: Uint8Array,
  send: SendRequest,
  trustedCertificates: readonly Certificate[] = [],
): Promise<Evidence> {
  const { certificate, certificates } = await checkTimestamp(token, data);

  if (!certificate) {
    throw new PdfError("network", "The timestamp server did not send its certificate");
  }

  return trustedCertificates.some(known => isSameCertificate(known, certificate))
    ? { certificates: [], proofs: [] }
    : collectEvidence(certificate, [...certificates, ...trustedCertificates], send);
}

/**
 * Ask about a certificate, and about all that vouch for it, up to one that vouches for itself. Throws if something is
 * missing.
 *
 * @param known Certificates that can be among them. Others are downloaded
 */
export async function collectEvidence(
  certificate: Certificate,
  known: readonly Certificate[],
  send: SendRequest,
): Promise<Evidence> {
  const certificates = [certificate];
  const proofs: Proof[] = [];

  // The list grows on the way
  for (const own of certificates) {
    if (await hasIssued(own, own)) {
      break;
    }

    if (certificates.length > MAX_ISSUERS) {
      throw new PdfError(
        "invalid-use",
        `The chain of certificates that confirm "${certificate.name}" is too long`,
      );
    }

    const issuer = await findIssuer(own, known, send);

    if (!issuer) {
      if (own === certificate) {
        throw new PdfError(
          "invalid-use",
          `The certificate of "${own.issuerName}" is missing, which confirms the certificate of "${own.name}"`,
        );
      }

      // Those who check it have the one above it themselves, and find out then if the list is right
      proofs.push(...(await downloadList(own, send)));
      break;
    }

    if (!isNeverRevoked(own)) {
      const answer = await ask(own, issuer, send);

      if (!answer || answer.statement.revoked) {
        throw new PdfError(
          "invalid-use",
          answer
            ? `The certificate of "${own.name}" was revoked`
            : `The certificate of "${own.name}" has no address to ask if it was revoked`,
        );
      }

      proofs.push(answer.proof);
    }

    certificates.push(issuer);
  }

  return { certificates, proofs };
}

/** The list that has a certificate if it is revoked. Older authorities can vouch for one that needs none of that */
async function downloadList(certificate: Certificate, send: SendRequest): Promise<Proof[]> {
  const list = await firstOf(
    certificate,
    listUrls(certificate).map(url => ({ url })),
    send,
    bytes => (isListFor(certificate, bytes) ? bytes : undefined),
  );

  return list ? [{ kind: "list", bytes: list }] : [];
}

const hasIssued = async (issuer: Certificate, certificate: Certificate): Promise<boolean> =>
  issuer.names.join() === certificate.issuerNames.join() &&
  (await checkIssuer(certificate, issuer)) !== "wrong-issuer";

/** Who has issued a certificate. Undefined if it does not say where to find that. */
async function findIssuer(
  certificate: Certificate,
  known: readonly Certificate[],
  send: SendRequest,
): Promise<Certificate | undefined> {
  for (const issuer of known) {
    if (await hasIssued(issuer, certificate)) {
      return issuer;
    }
  }

  return firstOf(
    certificate,
    issuerUrls(certificate).map(url => ({ url })),
    send,
    async file => {
      for (const issuer of certificatesOf(file)) {
        if (await hasIssued(issuer, certificate)) {
          return issuer;
        }
      }

      return undefined;
    },
  );
}
