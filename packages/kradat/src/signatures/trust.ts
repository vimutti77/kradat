/** Finds out if somebody that the caller trusts vouches for a certificate (RFC 5280, 6). */

import { PdfError } from "../syntax/errors";
import type { Asn1 } from "./asn1";
import {
  type Certificate,
  comparable,
  type Extension,
  isSameCertificate,
  isTrue,
  simplify,
} from "./certificate";
import { checkIssuer } from "./issuer";
import type { Revocation } from "./revocation";

/** Why a certificate cannot be trusted */
export type TrustProblem =
  /** No certificate that you trust has confirmed it */
  | "unknown"
  /** The certificate, or one above it, was not valid yet at that time, or had expired */
  | "expired"
  /**
   * The certificate, or one above it, was revoked by its issuer, for example after its key was
   * stolen
   */
  | "revoked"
  /**
   * There is no information on whether the certificate, or one above it, was revoked. See
   * `checkRevocation`
   */
  | "revocation-unknown"
  /** The certificate, or one above it, is only for something else, such as a web server */
  | "wrong-use"
  /** The certificate was signed with SHA-1 or a short RSA key, so somebody could have forged it */
  | "weak"
  /**
   * The certificate has rules that Kradat does not know, or the platform does not support its
   * algorithm
   */
  | "unsupported";

export interface TrustOptions {
  /** Those that the caller trusts */
  trustedCertificates: readonly Certificate[];
  /** Those that came with the document, and can be in between */
  others: readonly Certificate[];
  /** When all of them have to be valid */
  date: Date;
  use: "signature" | "timestamp";
  /** Find out what an authority says about a certificate that it has issued. Without it, that does not matter */
  revocationOf?: (certificate: Certificate, issuer: Certificate) => Promise<Revocation>;
}

/** What is known about a certificate */
export interface Trust {
  /** Why it cannot be trusted. Undefined if it can */
  problem?: TrustProblem;
  /** What authorities say about it, and about those that vouch for it */
  revocation: Revocation;
}

/** A certificate, the one that vouches for it, and so on. The last one is one that the caller trusts */
interface Path {
  certificates: readonly Certificate[];
  /** What is wrong with a signature between them */
  problem?: TrustProblem;
}

const ExtensionId = {
  keyUsage: "2.5.29.15",
  otherNames: "2.5.29.17",
  authority: "2.5.29.19",
  nameRules: "2.5.29.30",
  uses: "2.5.29.37",
} as const;

/**
 * A certificate can insist that these are known. The last ones are not looked at: under which terms
 * it was issued, which only matters to those who ask for some, and where to find the revoked ones.
 */
const KNOWN_EXTENSIONS: readonly string[] = /* @__PURE__ */ (() => [
  ...Object.values(ExtensionId),
  ...["2.5.29.32", "2.5.29.33", "2.5.29.36", "2.5.29.54", "2.5.29.31"],
])();

/** Bits of what a key is for: signatures, also those that are binding, and certificates (4.2.1.3) */
const MAY_SIGN = 0x80 | 0x40;
const MAY_VOUCH = 0x04;

const ANY_USE = "2.5.29.37.0";
const TIMESTAMPS = "1.3.6.1.5.5.7.3.8";
/** Mail, and documents: what the standard has (RFC 9336), and what Microsoft and Adobe have */
const FOR_DOCUMENTS: readonly string[] = [
  ...[ANY_USE, "1.3.6.1.5.5.7.3.4", "1.3.6.1.5.5.7.3.36"],
  ...["1.3.6.1.4.1.311.10.3.12", "1.2.840.113583.1.1.5"],
];
/** Web servers get theirs within seconds, and nobody looks at who asks. The last is for OCSP */
const FOR_SERVERS: readonly string[] = ["1.3.6.1.5.5.7.3.1", TIMESTAMPS, "1.3.6.1.5.5.7.3.9"];

/** Kinds of names (4.2.1.6) */
const EMAIL = 0x81;
const DOMAIN = 0x82;
const DIRECTORY = 0xa4;

/** A file can have any number of certificates that all say to be from each other */
const MAX_CHECKS = 100;

const UNKNOWN: Trust = { problem: "unknown", revocation: "unknown" };

const PROBLEMS: Record<Revocation, TrustProblem | undefined> = {
  good: undefined,
  revoked: "revoked",
  unknown: "revocation-unknown",
};

/** Find out if a certificate can be trusted. */
export async function judge(certificate: Certificate, options: TrustOptions): Promise<Trust> {
  const { trustedCertificates, revocationOf } = options;
  let first: Trust | undefined;

  if (trustedCertificates.length === 0) {
    return UNKNOWN;
  }

  for await (const path of pathsFrom({ certificates: [certificate] }, options, { count: 0 })) {
    const { certificates, problem = problemIn(certificates, options) } = path;

    // Nobody has to say anything about one that the caller trusts itself. And only those that somebody trusted
    // vouches for can say where to ask. Anyone else could name any address
    const said =
      problem || !revocationOf || certificates.length === 1
        ? undefined
        : await revocationIn(certificates, revocationOf);
    const found = { problem: problem ?? (said && PROBLEMS[said]), revocation: said ?? "unknown" };

    if (!found.problem) {
      return found;
    }

    first ??= found;
  }

  return first ?? UNKNOWN;
}

/** Whether one of some certificates was revoked. Nobody can do that with the last one, which the caller trusts. */
async function revocationIn(
  certificates: readonly Certificate[],
  revocationOf: NonNullable<TrustOptions["revocationOf"]>,
): Promise<Revocation> {
  let all: Revocation = "good";

  // From the authority down, since what a revoked one says does not count
  for (let i = certificates.length - 2; i >= 0; i--) {
    const own = await revocationOf(certificates[i], certificates[i + 1]);

    if (own === "revoked") {
      return own;
    }

    if (own === "unknown") {
      all = own;
    }
  }

  return all;
}

/** All ways to those that the caller trusts. An authority can have several certificates for a key. */
async function* pathsFrom(
  path: Path,
  options: TrustOptions,
  checks: { count: number },
): AsyncGenerator<Path> {
  const { certificates } = path;
  const last = certificates[certificates.length - 1];

  if (options.trustedCertificates.some(known => isSameCertificate(known, last))) {
    yield path;

    return;
  }

  for (const issuer of [...options.trustedCertificates, ...options.others]) {
    if (
      issuer.names.join() === last.issuerNames.join() &&
      !certificates.some(known => isSameCertificate(known, issuer)) &&
      checks.count++ < MAX_CHECKS
    ) {
      const found = await checkIssuer(last, issuer);

      if (found !== "wrong-issuer") {
        const next = { certificates: [...certificates, issuer], problem: path.problem ?? found };

        yield* pathsFrom(next, options, checks);
      }
    }
  }
}

function problemIn(
  certificates: readonly Certificate[],
  { date, use }: TrustOptions,
): TrustProblem | undefined {
  if (certificates.some(({ validFrom, validTo }) => date < validFrom || date > validTo)) {
    return "expired";
  }

  // Whoever trusts the certificate itself knows what it is for
  if (certificates.length === 1) {
    return undefined;
  }

  try {
    const [own] = certificates;
    const isKnown = ([id, { isCritical }]: [string, Extension]): boolean =>
      !isCritical || KNOWN_EXTENSIONS.includes(id);

    if (!certificates.every(({ extensions }) => [...extensions].every(isKnown))) {
      return "unsupported";
    }

    if (
      !hasKeyFor(own, MAY_SIGN) ||
      !certificates.slice(0, -1).every(certificate => isFor(certificate, use, certificate === own))
    ) {
      return "wrong-use";
    }

    for (let i = 1; i < certificates.length; i++) {
      const problem = problemWithIssuer(certificates[i], certificates.slice(0, i), {
        isTrusted: i === certificates.length - 1,
      });

      if (problem) {
        return problem;
      }
    }
  } catch (error) {
    if (error instanceof PdfError) {
      return "unsupported";
    }

    throw error;
  }

  return undefined;
}

/** What the key may be used for. Most certificates say it, but they do not have to. */
function hasKeyFor(certificate: Certificate, use: number): boolean {
  const bits = certificate.extension(ExtensionId.keyUsage)?.bits;

  return !bits || (bits[0] & use) !== 0;
}

/** What the certificate is for. An authority can say that for all those that it vouches for. */
function isFor(certificate: Certificate, use: TrustOptions["use"], isOwn: boolean): boolean {
  const uses = certificate.extension(ExtensionId.uses)?.items.map(({ oid }) => oid);

  if (use === "timestamp") {
    // The key of a server for timestamps does nothing else, and the certificate says so (RFC 3161, 2.3)
    return uses ? uses.includes(TIMESTAMPS) || (!isOwn && uses.includes(ANY_USE)) : !isOwn;
  }

  return (
    !uses ||
    uses.some(id => FOR_DOCUMENTS.includes(id)) ||
    !uses.some(id => FOR_SERVERS.includes(id))
  );
}

/** Whether a certificate may vouch for the ones below it (4.2.1.9 and 4.2.1.10). */
function problemWithIssuer(
  issuer: Certificate,
  below: readonly Certificate[],
  { isTrusted }: { isTrusted: boolean },
): TrustProblem | undefined {
  const { extensions } = issuer;
  const authority = issuer.extension(ExtensionId.authority)?.items;
  // The oldest ones cannot say it, or only with what their key is for. The caller knows that it is one
  const isOld = !authority && (extensions.size === 0 || extensions.has(ExtensionId.keyUsage));
  const maxBelow = authority?.[1]?.integer ?? Number.POSITIVE_INFINITY;
  // An authority can issue a new certificate to itself, which does not count
  const others = below.filter(
    (item, i) => i === 0 || item.names.join() !== item.issuerNames.join(),
  );

  if (
    !(authority ? isTrue(authority[0]) : isOld && isTrusted) ||
    !hasKeyFor(issuer, MAY_VOUCH) ||
    others.length - 1 > maxBelow
  ) {
    return "wrong-use";
  }

  const rules = issuer.extension(ExtensionId.nameRules);

  return rules && others.map(item => problemWithNames(item, rules)).find(Boolean);
}

/** Authorities can be limited to some names, such as those of one company (4.2.1.10). */
function problemWithNames(certificate: Certificate, rules: Asn1): TrustProblem | undefined {
  const [allowed, forbidden] = [0, 1].map(number =>
    (rules.tagged(number)?.items ?? []).map(item => item.at(0)),
  );

  for (const name of namesOf(certificate)) {
    const [must, mustNot] = [allowed, forbidden].map(list =>
      list.filter(({ tag }) => tag === name.tag),
    );

    if (must.length + mustNot.length === 0) {
      continue;
    }

    if (![EMAIL, DOMAIN, DIRECTORY].includes(name.tag)) {
      return "unsupported";
    }

    if (
      mustNot.some(rule => isWithin(name, rule)) ||
      (must.length > 0 && !must.some(rule => isWithin(name, rule)))
    ) {
      return "wrong-use";
    }
  }

  return undefined;
}

interface Name {
  tag: number;
  /** Those of a person have several */
  parts: readonly string[];
}

function namesOf(certificate: Certificate): Name[] {
  const { names, emails } = certificate;
  const others = certificate.extension(ExtensionId.otherNames)?.items ?? [];

  return [
    ...(names.length > 0 ? [{ tag: DIRECTORY, parts: names }] : []),
    ...emails.map(email => ({ tag: EMAIL, parts: [simplify(email)] })),
    ...others.map(name => ({ tag: name.tag, parts: partsOf(name) })),
  ];
}

const partsOf = (name: Asn1): string[] =>
  name.tag === DIRECTORY ? comparable(name.at(0)) : [simplify(name.text)];

function isWithin({ tag, parts }: Name, rule: Asn1): boolean {
  const limits = partsOf(rule);

  if (tag === DIRECTORY) {
    return limits.every((part, i) => part === parts[i]);
  }

  const [name] = parts;
  const [limit] = limits;

  if (tag === DOMAIN) {
    return limit === "" || `.${name}`.endsWith(`.${limit.replace(/^\./, "")}`);
  }

  // An address, all of a server, or all servers of a domain
  const server = name.slice(name.lastIndexOf("@") + 1);

  return limit.includes("@")
    ? name === limit
    : limit.startsWith(".")
      ? server.endsWith(limit)
      : limit === "" || server === limit;
}
