/** Lets signatures be checked for years, also after certificates have expired (ETSI EN 319 142-1, 5). */

import { PdfDocument, PdfError, PdfName } from "kradat";

import type { Certificate } from "./certificate";
import { type CheckOptions, examine, type TimestampCheck } from "./check-signatures";
import { addToStore } from "./document-store";
import { checkIssuer } from "./issuer";
import { ask, firstOf, issuerUrls, listUrls, type SendRequest } from "./online";
import { type Evidence, isListFor, isNeverRevoked, type Proof } from "./revocation";
import { certificatesOf } from "./signed-data";
import { requestTimestamp, TIMESTAMP_SIZE, type TimestampSource } from "./timestamp";

export interface ExtendOptions extends Omit<CheckOptions, "online"> {
  /** Those that you trust. All signatures have to be from somebody that they vouch for */
  trusted: readonly Certificate[];
  /**
   * Let a server confirm that all of it was there. This keeps the signatures checkable after the
   * certificates in the file have expired
   */
  timestamp?: TimestampSource;
  /** How to send the requests, if `fetch()` cannot reach the authorities */
  online?: SendRequest;
}

/** More than any certificate has above it */
const MAX_ISSUERS = 10;

/**
 * Let a server confirm that the document was there at this time, as it is now. Gives the file, as
 * `sign()` does.
 *
 * @param pdf The document, with all changes that belong to it
 * @param timestamp The address of the server, or a function that asks it
 */
export const addTimestamp = (
  pdf: PdfDocument,
  timestamp: TimestampSource,
): Promise<Uint8Array<ArrayBuffer>> =>
  pdf.saveSigned(
    {
      size: TIMESTAMP_SIZE,
      entries: {
        Type: PdfName.of("DocTimeStamp"),
        Filter: PdfName.of("Adobe.PPKLite"),
        SubFilter: PdfName.of("ETSI.RFC3161"),
      },
    },
    data => requestTimestamp(data, timestamp),
  );

/**
 * Keep the signatures of a file checkable for years: ask the authorities if the certificates were
 * revoked, and put their answers into the file. Gives the new file.
 *
 * @param file The bytes of the file
 */
export async function extendSignatures(
  file: Uint8Array | ArrayBuffer,
  { timestamp, online = fetch, ...options }: ExtendOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  const found: Evidence = { certificates: [], proofs: [] };
  const checks = await examine(file, { ...options, online }, found);

  if (checks.length === 0) {
    throw new PdfError("invalid-use", "The document has no signatures");
  }

  for (const check of checks) {
    requireTrust(check, `The signature "${check.field}"`, options.trusted);

    if (check.timestamp) {
      requireTrust(check.timestamp, `The timestamp of "${check.field}"`, options.trusted);
    }
  }

  const pdf = PdfDocument.load(new Uint8Array(file), options);

  addToStore(pdf, found);

  return timestamp === undefined ? pdf.save({ incremental: true }) : addTimestamp(pdf, timestamp);
}

/** What cannot be checked now cannot be checked later either, and nobody would notice. */
function requireTrust(
  { certificate, problems, trustProblem, revocation }: TimestampCheck,
  what: string,
  trusted: readonly Certificate[],
): void {
  // Later changes do not matter for that, and are still seen then
  const problem = problems.find(problem => problem !== "later-changes") ?? trustProblem;

  if (problem) {
    throw new PdfError("invalid-use", `${what} cannot be trusted (${problem})`);
  }

  // Nobody has to vouch for those that the caller knows
  if (revocation !== "good" && !trusted.some(known => known.equals(certificate))) {
    throw new PdfError(
      "network",
      `${what} cannot be extended: no authority says that the certificates were not revoked`,
    );
  }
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
      throw new PdfError("invalid-use", `Too many vouch for "${certificate.name}"`);
    }

    const issuer = await findIssuer(own, known, send);

    if (!issuer) {
      if (own === certificate) {
        throw new PdfError(
          "invalid-use",
          `The certificate of "${own.issuerName}" is missing, which vouches for "${own.name}"`,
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
            : `The certificate of "${own.name}" does not say who knows if it was revoked`,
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
