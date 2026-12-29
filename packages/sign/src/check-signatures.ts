/** Says who has signed a document, and if it is still what was signed (ISO 32000-1, 12.8). */

import {
  type AllowedChanges,
  decodeStream,
  type LoadOptions,
  PdfDict,
  PdfDocument,
  PdfError,
  type PdfSignatureField,
  PdfString,
  type PdfValue,
} from "kradat";

import { fitsKey } from "./algorithms";
import { Asn1, concat, sameBytes } from "./asn1";
import { Certificate, certificatesIn } from "./certificate";
import { isTimestamp, type LaterChange, laterChanges } from "./later-changes";
import {
  type CheckedData,
  checkSignedData,
  checkTimestamp,
  readSignature,
  type SignatureProblem,
} from "./signed-data";
import { findTrustProblem, type TrustProblem } from "./trust";
import { digest } from "./web-crypto";

export interface CheckOptions extends Pick<LoadOptions, "password"> {
  /**
   * Certificates of those that you trust: authorities that find out who somebody is before they
   * issue a certificate, or people that you know
   */
  trustedCertificates?: readonly Certificate[];
  /**
   * When certificates have to be valid, if no server has confirmed the date. Defaults to now,
   * because signers can say any date
   */
  date?: Date;
}

/** What signatures and timestamps have in common. */
export interface TimestampCheck {
  /** Whether nothing is wrong. This does not say if the certificate can be trusted */
  isIntact: boolean;
  /** Whether nothing is wrong, and somebody that you trust says whose certificate it is */
  isTrusted: boolean;
  /** Why the certificate cannot be trusted. Without the option `trustedCertificates`, it is always `unknown` */
  trustProblem?: TrustProblem;
  /** What is wrong, if anything is */
  problems: readonly SignatureProblem[];
  /**
   * Whose key it was made with. Anyone can make a certificate with any name, so do not rely on that
   * before `isTrusted` says so
   */
  certificate?: Certificate;
  /** All certificates that came with it, its own first */
  certificates: readonly Certificate[];
  /** When it was made. For a signature, that is only what the computer of the signer said */
  date?: Date;
}

export interface SignatureCheck extends TimestampCheck {
  /** `timestamp` is not from a person, but from a server that confirms the date of the document */
  type: "signature" | "timestamp";
  /** The name of the field that it is in */
  field: string;
  /** The date that a server has confirmed for the signature */
  timestamp?: TimestampCheck;
  /** Why it was signed, as the signer says */
  reason?: string;
  /** Where it was signed, as the signer says */
  location?: string;
  /** How to reach the signer, as the signer says */
  contact?: string;
  /** Which later changes the signature allows, if it says so */
  allowedChanges?: AllowedChanges;
  /** What was changed after it. Other signatures are changes as well */
  laterChanges: readonly LaterChange[];
  /** The file as it was signed, without what was added to it later */
  signedFile: Uint8Array<ArrayBuffer>;
}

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
 * Check all signatures of a file, the oldest one first. That needs the file as it is: a document
 * that was opened has to be saved first, incrementally.
 *
 * Whether certificates were revoked is not checked.
 *
 * @param file The bytes of the file
 */
export async function checkSignatures(
  file: Uint8Array | ArrayBuffer,
  options: CheckOptions = {},
): Promise<SignatureCheck[]> {
  // A copy, because the caller could change the array while this is waiting
  const bytes = new Uint8Array(file);
  const pdf = PdfDocument.load(bytes, options);
  const checks: SignatureCheck[] = [];

  for (const field of pdf.form) {
    if (field.type === "signature" && field.signature) {
      checks.push(await checkOne(bytes, options, { field, dict: field.signature, document: pdf }));
    }
  }

  // The order of the fields says nothing
  checks.sort((a, b) => a.signedFile.length - b.signedFile.length);

  return addTrust(checks, storedCertificates(pdf), options);
}

/** Say which certificates can be trusted, for signatures from the oldest one to the latest. */
async function addTrust(
  checks: readonly SignatureCheck[],
  stored: readonly Certificate[],
  { trustedCertificates = [], date: now = new Date() }: CheckOptions,
): Promise<SignatureCheck[]> {
  const others = [
    ...stored,
    ...checks.flatMap(({ certificates, timestamp }) => [
      ...certificates,
      ...(timestamp?.certificates ?? []),
    ]),
  ];
  const judge = async <T extends TimestampCheck>(
    check: T,
    use: SignatureCheck["type"],
    date: Date,
  ): Promise<T> => {
    const trustProblem = check.certificate
      ? await findTrustProblem(check.certificate, { trustedCertificates, others, date, use })
      : "unknown";

    return { ...check, trustProblem, isTrusted: check.isIntact && !trustProblem };
  };
  const judged: SignatureCheck[] = [];
  // Until when all that comes next is known to have been there
  let date = now;

  for (const check of checks.toReversed()) {
    const timestamp = check.timestamp && (await judge(check.timestamp, "timestamp", date));
    const confirmed = timestamp?.isTrusted ? earlier(timestamp.date, date) : date;
    const result = { ...(await judge(check, check.type, confirmed)), timestamp };

    judged.unshift(result);

    // It confirms the date of the whole file, with all signatures that are in it
    if (check.type === "timestamp" && result.isTrusted) {
      date = earlier(check.date, date);
    }
  }

  return judged;
}

const earlier = (a: Date | undefined, b: Date): Date => (a && a < b ? a : b);

/** Certificates that somebody has added for those who check signatures (ETSI EN 319 142-1, 5.4.2). */
function storedCertificates({ catalog }: PdfDocument): Certificate[] {
  const items = catalog.dict("DSS")?.array("Certs") ?? [];

  return items.flatMap(item => {
    const stream = new PdfDict({ item }).stream("item");

    return stream ? certificatesIn(decodeStream(stream).data) : [];
  });
}

async function checkOne(
  file: Uint8Array<ArrayBuffer>,
  options: Pick<LoadOptions, "password">,
  now: Signed,
): Promise<SignatureCheck> {
  const range = readRange(file, now.dict);
  const end = range?.end ?? file.length;
  const signed = file.subarray(0, end);
  // Some programs put a line end behind the file, and some ways to send it do that as well
  const isWhole = file.subarray(end).every(isSpace);
  const then = range && (isWhole ? now : findSigned(signed, options, now));

  if (!range || !then) {
    return result(now, { problems: new Set(["damaged"]), certificates: [] }, { signed: file });
  }

  const checked = await checkContents(then.dict, range);
  const rules = readRules(then.dict);
  const changes = isWhole ? [] : laterChanges(then.document, now.document);

  if (!changes.every(change => isAllowed(change, rules))) {
    checked.problems.add("later-changes");
  }

  const timestamp =
    checked.timestamp && checked.signature
      ? toTimestampCheck(await checkTimestamp(checked.timestamp, checked.signature))
      : undefined;

  return result(then, checked, { signed, changes, timestamp, rules });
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
  options: Pick<LoadOptions, "password">,
  { field, dict }: Signed,
): Signed | undefined {
  let document: PdfDocument;

  try {
    document = PdfDocument.load(file, options);
  } catch (error) {
    if (error instanceof PdfError) {
      return undefined;
    }

    throw error;
  }

  const found = document.form.get(field.name);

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
