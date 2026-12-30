/** Finds out if a certificate was revoked: from answers (RFC 6960), and from lists (RFC 5280, 5). */

import { PdfError } from "../syntax/errors";
import { fitsKey, isWeak, readAlgorithm, readHash } from "./algorithms";
import { Asn1, sameBytes, Tag } from "./asn1";
import {
  type Certificate,
  certificatesIn,
  comparable,
  isTrue,
  readExtensions,
} from "./certificate";
import { checkIssuer } from "./issuer";
import { digest } from "./web-crypto";

/**
 * Whether a certificate was revoked. An authority revokes a certificate if, for example, its key
 * was stolen.
 */
export type Revocation =
  /** The certificate was not revoked at that time */
  | "good"
  | "revoked"
  /** There is no information, or none for that time */
  | "unknown";

/** What an authority has said about a certificate */
export interface Statement {
  /** Since when it does not count anymore, if that is so */
  revoked?: Date;
  /** When this was said */
  from: Date;
  /** When there was something newer at the latest */
  until: Date;
}

/** What others need to check certificates later on */
export interface Evidence {
  certificates: Certificate[];
  proofs: Proof[];
}

/** What an authority has said, as it was sent: an answer about a certificate, or a list of all revoked ones */
export interface Proof {
  kind: "answer" | "list";
  bytes: Uint8Array;
}

const ExtensionId = {
  keyUsage: "2.5.29.15",
  authority: "2.5.29.19",
  /** For which certificates a list is */
  scope: "2.5.29.28",
  /** Where the lists are for a certificate */
  lists: "2.5.29.31",
  uses: "2.5.29.37",
  /** It is valid for such a short time that nobody revokes it (RFC 9608) */
  neverRevoked: "2.5.29.56",
} as const;

/** For servers that answer for an authority (RFC 6960, 4.2.2.2) */
const FOR_ANSWERS = "1.3.6.1.5.5.7.3.9";

/** How long something is true if the authority does not say it. Then it always knows something newer (4.2.2.1) */
const A_DAY = 24 * 60 * 60 * 1000;

/** The bit that says that a key is for lists (RFC 5280, 4.2.1.3) */
const MAY_LIST = 0x02;

const CONTEXT = 0x80;
const EXPLICIT_0 = 0xa0;
const EXPLICIT_1 = 0xa1;

const dayAfter = (date: Date): Date => new Date(date.getTime() + A_DAY);

/** The last one of some statements that says something about a certificate. */
export function latest(
  statements: readonly (Statement | undefined)[],
  { validTo }: Certificate,
): Statement | undefined {
  let last: Statement | undefined;

  for (const statement of statements) {
    // Authorities forget about certificates that are not valid anymore
    if (
      statement &&
      (statement.revoked || statement.from <= validTo) &&
      (!last || statement.from > last.from || (!last.revoked && +statement.from === +last.from))
    ) {
      last = statement;
    }
  }

  return last;
}

/** What a statement means for something that was signed at a date. */
export function meaningOf(statement: Statement | undefined, date: Date): Revocation {
  if (statement?.revoked) {
    // What was signed before that still counts
    return statement.revoked <= date ? "revoked" : "good";
  }

  return statement && date <= statement.until ? "good" : "unknown";
}

/** Whether nobody can revoke a certificate. */
export const isNeverRevoked = (certificate: Certificate): boolean =>
  certificate.extensions.has(ExtensionId.neverRevoked);

/** The names of all lists that a certificate would be in if it was revoked (RFC 5280, 4.2.1.13) */
export const listsOf = (certificate: Certificate): Asn1[] =>
  (certificate.extension(ExtensionId.lists)?.items ?? []).flatMap(
    point => point.tagged(0)?.tagged(0)?.items ?? [],
  );

/**
 * What an authority says about a certificate in an answer, or in a list. Undefined if that is not from the authority, or
 * is about others.
 */
export async function statementIn(
  { kind, bytes }: Proof,
  certificate: Certificate,
  issuer: Certificate,
): Promise<Statement | undefined> {
  try {
    const proof = Asn1.read(bytes);

    if (kind === "list") {
      return await readList(proof, certificate, issuer);
    }

    // Whether the server had an answer comes first, but some programs keep only what is signed (4.2.1)
    const isWhole = proof.at(0).tag === Tag.enumerated;

    return await readAnswer(
      isWhole ? Asn1.read(proof.at(1).at(0).at(1).octets) : proof,
      certificate,
      issuer,
    );
  } catch (error) {
    if (error instanceof PdfError) {
      return undefined;
    }

    throw error;
  }
}

/** Read the answer to a question about a certificate (RFC 6960, 4.2.1). */
async function readAnswer(
  answer: Asn1,
  certificate: Certificate,
  issuer: Certificate,
): Promise<Statement | undefined> {
  // Who answers, when, and about which certificates
  const [, , answers, ...more] = answer.at(0).items.filter(({ tag }) => tag !== EXPLICIT_0);

  for (const item of answers?.items ?? []) {
    if (!(await isAbout(item.at(0), certificate, issuer))) {
      continue;
    }

    const status = item.at(1);
    const from = item.at(2).date;
    const others = item.items.slice(3);
    const until = others.find(({ tag }) => tag === EXPLICIT_0)?.at(0).date ?? dayAfter(from);
    const extensions = [...more, ...others]
      .filter(({ tag }) => tag === EXPLICIT_1)
      .flatMap(list => [...readExtensions(list.at(0)).values()]);
    const revoked = status.tag === EXPLICIT_1 ? status.at(0).date : undefined;

    // Neither good nor revoked, or something that is not known here
    if ((!revoked && status.tag !== CONTEXT) || extensions.some(({ isCritical }) => isCritical)) {
      return undefined;
    }

    const servers = (answer.items[3]?.at(0).items ?? []).flatMap(({ bytes }) =>
      certificatesIn(bytes),
    );

    return whenProven({ revoked, from, until }, answer, [
      issuer,
      ...(await serversFor(issuer, servers, from)),
    ]);
  }

  return undefined;
}

/** Whether an answer is about a certificate. It has hashes of who has issued it, and its number. */
async function isAbout(id: Asn1, certificate: Certificate, issuer: Certificate): Promise<boolean> {
  const hash = readHash(id.at(0));

  return (
    hash !== undefined &&
    sameBytes(id.at(3).bytes, certificate.serial) &&
    sameBytes(id.at(1).octets, await digest(hash, certificate.issuer)) &&
    sameBytes(id.at(2).octets, await digest(hash, issuer.publicKey.at(1).bits))
  );
}

/** Those that an authority lets answer for it. It has to say so itself (4.2.2.2). */
async function serversFor(
  issuer: Certificate,
  servers: readonly Certificate[],
  date: Date,
): Promise<Certificate[]> {
  const found: Certificate[] = [];

  for (const server of servers) {
    const uses = server.extension(ExtensionId.uses)?.items.map(({ oid }) => oid) ?? [];

    if (
      uses.includes(FOR_ANSWERS) &&
      date >= server.validFrom &&
      date <= server.validTo &&
      server.issuerNames.join() === issuer.names.join() &&
      (await checkIssuer(server, issuer)) === undefined
    ) {
      found.push(server);
    }
  }

  return found;
}

/** The parts of a list, from the name of who has made it on (RFC 5280, 5.1) */
const partsOf = (list: Asn1): readonly Asn1[] =>
  list.at(0).items.slice(list.at(0).at(0).tag === Tag.integer ? 2 : 1);

/** Whether a list says to be from who has issued a certificate. Only the key of that one can tell if it is true. */
export function isListFor(certificate: Certificate, bytes: Uint8Array): boolean {
  try {
    const name = partsOf(Asn1.read(bytes)).at(0);

    return name !== undefined && comparable(name).join() === certificate.issuerNames.join();
  } catch (error) {
    if (error instanceof PdfError) {
      return false;
    }

    throw error;
  }
}

/** Look for a certificate in a list of all that are revoked. */
async function readList(
  list: Asn1,
  certificate: Certificate,
  issuer: Certificate,
): Promise<Statement | undefined> {
  const [name, start, ...others] = partsOf(list);

  if (!start || comparable(name).join() !== certificate.issuerNames.join()) {
    return undefined;
  }

  const from = start.date;
  const until =
    others.find(({ tag }) => tag === Tag.utcTime || tag === Tag.generalizedTime)?.date ??
    dayAfter(from);
  const entries = others.find(({ tag }) => tag === Tag.sequence)?.items ?? [];
  const extensions = readExtensions(others.find(({ tag }) => tag === EXPLICIT_0)?.at(0));
  const scope = extensions.get(ExtensionId.scope);

  // Such as lists that only have what is new since another one
  if ([...extensions].some(([id, { isCritical }]) => isCritical && id !== ExtensionId.scope)) {
    return undefined;
  }

  const entry = entries.find(item => sameBytes(item.at(0).bytes, certificate.serial));

  if (scope && !isInScope(Asn1.read(scope.value), certificate, entry !== undefined)) {
    return undefined;
  }

  const uses = issuer.extension(ExtensionId.keyUsage)?.bits;

  if (!entry && uses && (uses[0] & MAY_LIST) === 0) {
    return undefined;
  }

  return whenProven({ revoked: entry?.at(1).date, from, until }, list, [issuer]);
}

/**
 * Whether a certificate would be in a list if it was revoked. Authorities can have several, for example for a part of
 * their certificates (5.2.5).
 */
function isInScope(scope: Asn1, certificate: Certificate, isListed: boolean): boolean {
  const [point, onlyPeople, onlyAuthorities, reasons, isForOthers, onlyAttributes] = Array.from(
    { length: 6 },
    (_, number) => scope.tagged(number),
  );
  const isSet = (flag: Asn1 | undefined): boolean =>
    flag?.content.some(byte => byte !== 0) ?? false;
  const isAuthority = isTrue(certificate.extension(ExtensionId.authority)?.items[0]);

  if (isSet(isForOthers) || isListed) {
    // The numbers can be those of other authorities
    return !isSet(isForOthers);
  }

  if (isSet(isAuthority ? onlyPeople : onlyAuthorities) || reasons || isSet(onlyAttributes)) {
    return false;
  }

  const names = point?.tagged(0)?.items ?? [];

  return (
    !point ||
    listsOf(certificate).some(({ bytes }) => names.some(name => sameBytes(name.bytes, bytes)))
  );
}

/** Something that was said, if the key of one of these has signed it. */
async function whenProven(
  statement: Statement,
  signed: Asn1,
  signers: readonly Certificate[],
): Promise<Statement | undefined> {
  const algorithm = readAlgorithm(signed.at(1), undefined);

  for (const { publicKey } of algorithm ? signers : []) {
    if (algorithm && (await fitsKey(publicKey, algorithm, signed.at(2).bits, signed.at(0).bytes))) {
      // Others can make up what is signed with SHA-1. But nobody has a reason to say that something was revoked
      return statement.revoked || !isWeak(publicKey, algorithm) ? statement : undefined;
    }
  }

  return undefined;
}
