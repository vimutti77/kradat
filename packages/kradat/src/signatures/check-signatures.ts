/** Says who has signed a document, and if it is still what was signed (ISO 32000-1, 12.8). */

import type { PdfDocument } from "../document/document";
import { loadPdf, type LoadPdfOptions } from "../document/load";
import type { AllowedChanges } from "../document/save-signed";
import { getField, getFields } from "../forms/get-fields";
import type { PdfSignatureField } from "../forms/signature-field";
import { copyOfBytes } from "../syntax/bytes";
import { needWord, PdfError } from "../syntax/errors";
import { strictOptionsOf } from "../syntax/options";
import { PdfDict, PdfString, type PdfValue } from "../syntax/values";
import { fitsKey } from "./algorithms";
import { Asn1, concat, sameBytes } from "./asn1";
import { Certificate, isSameCertificate } from "./certificate";
import { readStore } from "./document-store";
import { isTimestamp, type LaterChange, laterChanges } from "./later-changes";
import { ask, type SendRequest } from "./online";
import {
  type Evidence,
  isNeverRevoked,
  latest,
  meaningOf,
  type Proof,
  type Revocation,
  type Statement,
  statementIn,
} from "./revocation";
import {
  type CheckedData,
  checkSignedData,
  checkTimestamp,
  readSignature,
  type SignatureProblem,
} from "./signed-data";
import { checkCertificates } from "./signer";
import { judge, type TrustOptions, type TrustProblem } from "./trust";
import { digest } from "./web-crypto";

export interface CheckSignaturesOptions extends Pick<LoadPdfOptions, "password"> {
  /**
   * The certificates that you trust: authorities that check who somebody is before they issue a
   * certificate, or people that you know. Without it, `isTrusted` is always false. `isIntact` still
   * says whether the file was changed
   */
  trustedCertificates?: readonly Certificate[];
  /**
   * The date when certificates have to be valid, if no server has confirmed the date of the
   * signature. Defaults to now, because signers can use any date
   */
  date?: Date;
  /**
   * How to find out whether a certificate was revoked, for example after its key was stolen. If
   * there is no information, the certificate is not trusted:
   *
   * - `online` looks in the file, and asks the authorities about the rest. Kradat only asks
   *   authorities that are in `trustedCertificates`, or that one of these has confirmed
   * - `offline` only looks in the file
   * - `false` does not check this at all. Use it for certificates of a company that has no server
   *   to ask
   *
   * Defaults to `offline`
   */
  checkRevocation?: "online" | "offline" | false;
  /**
   * Sends the requests to the authorities with `online`, for example through your own server,
   * because web pages cannot reach most authorities. Defaults to `fetch()`
   */
  fetch?: SendRequest;
}

/** The properties that signatures and timestamps have in common */
export interface TimestampCheck {
  /**
   * Whether the signature has no `problems`. This does not mean that the certificate can be trusted
   */
  readonly isIntact: boolean;
  /**
   * Whether the signature has no `problems`, and its certificate is confirmed by one that you
   * trust, and not revoked. `checkRevocation` sets how Kradat finds out about revoked certificates
   */
  readonly isTrusted: boolean;
  /**
   * Why the certificate cannot be trusted. Without the option `trustedCertificates`, this is always
   * `unknown`
   */
  readonly trustProblem?: TrustProblem;
  /**
   * Whether the certificate, or one above it, was revoked, according to the authorities. It is
   * `unknown` if Kradat did not ask them, or if they did not answer. It is also `unknown` for
   * certificates that are in `trustedCertificates` themselves
   */
  readonly revocation: Revocation;
  /** The problems of the signature. Empty if there are none */
  readonly problems: readonly SignatureProblem[];
  /**
   * The certificate of the signer. Anyone can make a certificate with any name, so do not rely on
   * the name unless `isTrusted` is true
   */
  readonly certificate?: Certificate;
  /** All certificates in the signature. The certificate of the signer comes first */
  readonly certificates: readonly Certificate[];
  /**
   * The date of the signature. For a signature by a person, this is only the date of their computer
   */
  readonly date?: Date;
}

export interface SignatureCheck extends TimestampCheck {
  /**
   * `signature`, or `timestamp` if it is not from a person, but from a server that confirms the
   * date of the document
   */
  readonly type: "signature" | "timestamp";
  /** The name of the signature field */
  readonly field: string;
  /** The timestamp of a server, which confirms the date of the signature */
  readonly timestamp?: TimestampCheck;
  /** The reason for signing, according to the signer */
  readonly reason?: string;
  /** The place of signing, according to the signer */
  readonly location?: string;
  /** How to contact the signer, according to the signer */
  readonly contact?: string;
  /** The later changes that the signature allows, if the signer set them */
  readonly allowedChanges?: AllowedChanges;
  /** The changes after this signature, including other signatures */
  readonly laterChanges: readonly LaterChange[];
  /** The file as it was when it was signed, without later changes */
  readonly signedFile: Uint8Array<ArrayBuffer>;
}

const WAYS = { online: true, offline: true };

/** `/P` in who certifies a document (Table 254) */
const ALLOWED_CHANGES: readonly (AllowedChanges | undefined)[] = [
  undefined,
  "nothing",
  "forms",
  "comments",
];
const DEFAULT_PERMISSION = 2;

/** What a signature says about later changes */
interface Rules {
  allowedChanges?: AllowedChanges;
  /** Whether a field may no longer be changed */
  isLocked: (field: string) => boolean;
}

/** A signature in the version of the document that it was made for */
interface Signed {
  field: PdfSignatureField;
  dict: PdfDict;
  document: PdfDocument;
}

/**
 * Check all signatures of a file, the oldest one first. This needs the bytes of the file. If you
 * have opened the document, save it first with `incremental: true`.
 *
 * @param file The bytes of the file
 */
export const checkSignatures = (
  file: Uint8Array | ArrayBuffer,
  options: CheckSignaturesOptions = {},
): Promise<SignatureCheck[]> => examine(file, options);

/**
 * The same, and keep what was found out.
 *
 * @param found Gets who vouches for each certificate, and what authorities have said about it
 */
export async function examine(
  file: Uint8Array | ArrayBuffer,
  options: CheckSignaturesOptions,
  found?: Map<Certificate, Evidence>,
): Promise<SignatureCheck[]> {
  options = strictOptionsOf(options);
  checkCertificates(options.trustedCertificates ?? []);

  if (options.checkRevocation !== undefined && options.checkRevocation !== false) {
    needWord(WAYS, options.checkRevocation, "`checkRevocation` of signatures", ["false"]);
  }

  // A copy, because the caller could change the array while this is waiting
  const bytes = copyOfBytes(file);
  const pdf = loadPdf(bytes, options);
  const checks: SignatureCheck[] = [];
  const store = readStore(pdf);

  for (const field of getFields(pdf)) {
    if (field.type === "signature" && field.signature) {
      checks.push(
        await checkOne(
          bytes,
          options,
          { field, dict: field.signature, document: pdf },
          store.proofs,
        ),
      );
    }
  }

  // The order of the fields says nothing
  checks.sort((a, b) => a.signedFile.length - b.signedFile.length);

  return addTrust(checks, store, options, found);
}

/** Say which certificates can be trusted, for signatures from the oldest one to the latest. */
async function addTrust(
  checks: readonly SignatureCheck[],
  { certificates: stored, proofs }: Evidence,
  options: CheckSignaturesOptions,
  found: Map<Certificate, Evidence> | undefined,
): Promise<SignatureCheck[]> {
  const { trustedCertificates = [], date: now = new Date(), checkRevocation = "offline" } = options;
  const send = checkRevocation === "online" ? (options.fetch ?? fetch) : undefined;
  const find = checkRevocation === false ? undefined : findRevocations(proofs, send);
  const others = [
    ...stored,
    ...checks.flatMap(({ certificates, timestamp }) => [
      ...certificates,
      ...(timestamp?.certificates ?? []),
    ]),
  ];
  const addTo = async <T extends TimestampCheck>(
    check: T,
    use: SignatureCheck["type"],
    date: Date,
  ): Promise<T> => {
    const { certificate } = check;
    const kept: Evidence = { certificates: [], proofs: [] };
    // Nobody can say in the file what comes after it. So it is enough that the certificate of a server was good when
    // the timestamp was made, unless somebody says that it was revoked
    const made = use === "timestamp" ? earlier(check.date, date) : date;
    const revocationOf: TrustOptions["revocationOf"] =
      find && ((own, issuer) => find(own, issuer, { made, date, kept }));
    const { problem: trustProblem, revocation } = certificate
      ? await judge(certificate, { trustedCertificates, others, date, use, revocationOf })
      : ({ problem: "unknown", revocation: "unknown" } as const);

    if (certificate) {
      found?.set(certificate, kept);
    }

    return { ...check, trustProblem, revocation, isTrusted: check.isIntact && !trustProblem };
  };
  const judged: SignatureCheck[] = [];
  // Until when all that comes next is known to have been there
  let date = now;

  for (const check of checks.toReversed()) {
    const timestamp = check.timestamp && (await addTo(check.timestamp, "timestamp", date));
    const confirmed = timestamp?.isTrusted ? earlier(timestamp.date, date) : date;
    const result = { ...(await addTo(check, check.type, confirmed)), timestamp };

    judged.unshift(result);

    // It confirms the date of the whole file, with all signatures that are in it
    if (check.type === "timestamp" && result.isTrusted) {
      date = earlier(check.date, date);
    }
  }

  return judged;
}

const earlier = (a: Date | undefined, b: Date): Date => (a && a < b ? a : b);

interface RevocationOptions {
  /** When the certificate was used */
  made: Date;
  /** Until when it is known that it was used. If it was revoked before that, nobody knows what was first */
  date: Date;
  /** Gets what somebody needs to find out the same */
  kept: Evidence;
}

/**
 * Find out about certificates from what is in the file, and from their authorities.
 *
 * @param send Without it, nobody is asked
 */
function findRevocations(
  proofs: readonly Proof[],
  send: SendRequest | undefined,
): (
  certificate: Certificate,
  issuer: Certificate,
  options: RevocationOptions,
) => Promise<Revocation> {
  const fromFile = async (certificate: Certificate, issuer: Certificate) =>
    latest(
      await Promise.all(proofs.map(proof => statementIn(proof, certificate, issuer))),
      certificate,
    );
  const fromAuthority = async (
    certificate: Certificate,
    issuer: Certificate,
  ): Promise<{ proof: Proof; statement: Statement } | undefined> => {
    try {
      return send ? await ask(certificate, issuer, send) : undefined;
    } catch (error) {
      // Nobody knows then. The caller can see that
      if (error instanceof PdfError) {
        return undefined;
      }

      throw error;
    }
  };
  // The same authorities vouch for many signatures
  const [said, asked] = [once(fromFile), once(fromAuthority)];

  return async (certificate, issuer, { made, date, kept }) => {
    kept.certificates.push(certificate, issuer);

    if (isNeverRevoked(certificate)) {
      return "good";
    }

    let last = await said(certificate, issuer);

    // What was said before the date can have changed since
    if (!last || (!last.revoked && last.from < date)) {
      const answer = await asked(certificate, issuer);

      last = latest([last, answer?.statement], certificate);

      if (answer) {
        kept.proofs.push(answer.proof);
      }
    }

    return meaningOf(last, last?.revoked ? date : made);
  };
}

/** Do something only once for each certificate. */
function once<T>(
  run: (certificate: Certificate, issuer: Certificate) => Promise<T>,
): (certificate: Certificate, issuer: Certificate) => Promise<T> {
  const results: Array<{ of: readonly Certificate[]; result: Promise<T> }> = [];

  return (certificate, issuer) => {
    const known = results.find(
      ({ of: [own, other] }) =>
        isSameCertificate(own, certificate) && isSameCertificate(other, issuer),
    );

    if (known) {
      return known.result;
    }

    const result = run(certificate, issuer);

    results.push({ of: [certificate, issuer], result });

    return result;
  };
}

async function checkOne(
  file: Uint8Array<ArrayBuffer>,
  options: Pick<LoadPdfOptions, "password">,
  now: Signed,
  proofs: Proof[],
): Promise<SignatureCheck> {
  const range = readRange(file, now.dict);
  const end = range?.end ?? file.length;
  const signed = file.subarray(0, end);
  // Some programs put a line end behind the file, and some ways to send it do that as well
  const isWhole = file.subarray(end).every(isSpace);
  const then = range && (isWhole ? now : findSigned(signed, options, now));

  if (!range || !then) {
    return result(
      now,
      { problems: new Set(["damaged"]), certificates: [], proofs: [] },
      { signed: file },
    );
  }

  const checked = await checkContents(then.dict, range);
  const rules = readRules(then.dict);
  const changes = isWhole ? [] : laterChanges(then.document, now.document);

  if (!changes.every(change => isAllowed(change, rules))) {
    checked.problems.add("later-changes");
  }

  const timestamp =
    checked.timestamp && checked.signature
      ? await checkTimestamp(checked.timestamp, checked.signature)
      : undefined;

  proofs.push(...checked.proofs, ...(timestamp?.proofs ?? []));

  return result(then, checked, {
    ...{ signed, changes, rules },
    timestamp: timestamp && toTimestampCheck(timestamp),
  });
}

function result(
  { field, dict }: Signed,
  checked: CheckedData,
  more: {
    signed: Uint8Array<ArrayBuffer>;
    changes?: readonly LaterChange[];
    timestamp?: TimestampCheck;
    rules?: Rules;
  },
): SignatureCheck {
  return {
    ...toTimestampCheck(checked),
    date: checked.date ?? dict.string("M")?.date,
    type: isTimestamp(field.dict) ? "timestamp" : "signature",
    field: field.name,
    timestamp: more.timestamp,
    reason: dict.text("Reason"),
    location: dict.text("Location"),
    contact: dict.text("ContactInfo"),
    allowedChanges: more.rules?.allowedChanges,
    laterChanges: more.changes ?? [],
    signedFile: more.signed,
  };
}

const toTimestampCheck = (checked: CheckedData): TimestampCheck => ({
  isIntact: checked.problems.size === 0,
  // See `addTrust`
  isTrusted: false,
  revocation: "unknown",
  problems: [...checked.problems],
  certificate: checked.certificate,
  certificates: checked.certificates,
  date: checked.date,
});

/** The bytes that a signature is for, and the signature itself */
interface SignedRange {
  data: Uint8Array;
  contents: Uint8Array;
  /** Where the signed file ends */
  end: number;
}

/**
 * Find what a signature is for: the whole file, except for the signature itself. Anything else that
 * is left out could be changed without anyone noticing, so then this gives undefined.
 */
function readRange(file: Uint8Array, dict: PdfDict): SignedRange | undefined {
  const range = dict.numbers("ByteRange") ?? [];
  const [start, from, to, length] = range;
  const contents = dict.string("Contents")?.bytes;

  if (
    range.length !== 4 ||
    !range.every(number => Number.isInteger(number) && number >= 0) ||
    start !== 0 ||
    from >= to ||
    to >= file.length
  ) {
    return undefined;
  }

  // It is written as `<3082…>`. Some programs sign the brackets as well, which does no harm
  const gap = new TextDecoder("latin1").decode(file.subarray(from, to));

  if (!contents || !/^<?[\da-fA-F\s]*>?$/.test(gap) || !sameBytes(hexBytes(gap), contents)) {
    return undefined;
  }

  // Files can lose their last line end. If more is missing, the hash tells
  const end = to + length;

  return { data: concat([file.subarray(0, from), file.subarray(to, end)]), contents, end };
}

const hexBytes = (text: string): Uint8Array =>
  Uint8Array.from(text.match(/[\da-f]\s*[\da-f]?/gi) ?? [], pair =>
    Number.parseInt(pair.replace(/\s/g, "").padEnd(2, "0"), 16),
  );

/** White space, and the zeros that some programs fill files up with (7.2.2) */
const isSpace = (byte: number): boolean =>
  byte === 0x20 || byte === 0 || (byte >= 0x09 && byte <= 0x0d && byte !== 0x0b);

/**
 * Find a signature in the file that it was made for. It is not there if it was copied from
 * somewhere else, and the current version could say other things about it.
 */
function findSigned(
  file: Uint8Array,
  options: Pick<LoadPdfOptions, "password">,
  { field, dict }: Signed,
): Signed | undefined {
  let document: PdfDocument;

  try {
    document = loadPdf(file, options);
  } catch (error) {
    if (error instanceof PdfError) {
      return undefined;
    }

    throw error;
  }

  const found = getField(document, field.name);

  return found?.type === "signature" &&
    found.signature &&
    // A part of a file has no tables that can be used
    document.objects.source?.xrefStart !== undefined &&
    isSameSignature(found.signature, dict)
    ? { field: found, dict: found.signature, document }
    : undefined;
}

const isSameSignature = (a: PdfDict, b: PdfDict): boolean => {
  const [range, other] = [a, b].map(dict => dict.numbers("ByteRange") ?? []);
  const [contents, otherContents] = [a, b].map(dict => dict.string("Contents")?.bytes);

  return (
    range.join() === other.join() &&
    contents !== undefined &&
    otherContents !== undefined &&
    sameBytes(contents, otherContents)
  );
};

/** Check the signature itself, in any of the formats that PDF files have (12.8.3). */
async function checkContents(dict: PdfDict, { data, contents }: SignedRange): Promise<CheckedData> {
  switch (dict.name("SubFilter")) {
    case "ETSI.RFC3161":
      return checkTimestamp(contents, data);
    case "adbe.pkcs7.sha1": {
      // Signs the hash of the document as if it were the document
      const checked = await checkSignedData(contents);

      if (!sameBytes(await digest("SHA-1", data), checked.content?.bytes ?? new Uint8Array(0))) {
        checked.problems.add("changed");
      }

      checked.problems.add("weak");

      return checked;
    }
    case "adbe.x509.rsa_sha1":
      return checkPlainRsa(dict, contents, data);
    default:
      // The others differ in what has to be in it, but not in how it is written
      return checkSignedData(contents, data);
  }
}

/** The oldest format has nothing but the signature. The certificates are next to it (12.8.3.2). */
function checkPlainRsa(
  dict: PdfDict,
  contents: Uint8Array,
  data: Uint8Array,
): Promise<CheckedData> {
  return readSignature(async checked => {
    const entry = dict.get("Cert");
    const items: readonly PdfValue[] = Array.isArray(entry) ? entry : [entry ?? null];

    checked.certificates = items
      .filter(item => item instanceof PdfString)
      .map(({ bytes }) => new Certificate(bytes));
    checked.certificate = checked.certificates[0];

    if (!checked.certificate) {
      checked.problems.add("damaged");

      return;
    }

    const fits = await fitsKey(
      checked.certificate.publicKey,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" },
      Asn1.read(contents).octets,
      data,
    );

    if (!fits) {
      checked.problems.add(fits === undefined ? "unsupported" : "changed");
    }

    checked.problems.add("weak");
  });
}

/** What a signature says about later changes: which ones, and in which fields (12.8.2). */
function readRules(dict: PdfDict): Rules {
  const references = (dict.array("Reference") ?? []).map(item =>
    new PdfDict({ item }).dict("item"),
  );
  const paramsOf = (method: string): PdfDict[] =>
    references
      .filter(reference => reference?.name("TransformMethod") === method)
      .map(reference => reference?.dict("TransformParams") ?? new PdfDict());
  const [certification] = paramsOf("DocMDP");
  const locks = paramsOf("FieldMDP");

  return {
    allowedChanges:
      certification && ALLOWED_CHANGES[certification.number("P") ?? DEFAULT_PERMISSION],
    isLocked: field =>
      locks.some(lock => {
        const isNamed = (lock.array("Fields") ?? []).some((_, i, fields) => {
          const name = new PdfDict({ name: fields[i] }).text("name");

          return name !== undefined && `${field}.`.startsWith(`${name}.`);
        });

        switch (lock.name("Action")) {
          case "Include":
            return isNamed;
          case "Exclude":
            return !isNamed;
          default:
            return true;
        }
      }),
  };
}

/**
 * Whether a signature allows a later change. Without rules, that is only for more signatures: who
 * has signed did not say that anything else is fine.
 */
function isAllowed(change: LaterChange, { allowedChanges, isLocked }: Rules): boolean {
  switch (change.type) {
    case "info":
    case "timestamp":
      return true;
    case "signature":
      return allowedChanges !== "nothing" && !isLocked(change.field);
    case "field":
      return (
        (allowedChanges === "forms" || allowedChanges === "comments") && !isLocked(change.field)
      );
    case "comment":
      return allowedChanges === "comments";
    default:
      return false;
  }
}
