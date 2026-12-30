/** Asks authorities about certificates that they have issued. */

import { PdfError } from "../syntax/errors";
import { type Asn1, concat, NULL, octetString, oid, sequence } from "./asn1";
import type { Certificate } from "./certificate";
import { listsOf, type Proof, type Statement, statementIn } from "./revocation";
import { digest, source } from "./web-crypto";

/** Sends a request to an authority or a timestamp server, as `fetch()` does. */
export type SendRequest = (request: Request) => Promise<Response>;

/** Where to find out more about a certificate (RFC 5280, 4.2.2.1), and the two things that can be there */
const MORE = "1.3.6.1.5.5.7.1.1";
const ANSWERS = "1.3.6.1.5.5.7.48.1";
const ISSUERS = "1.3.6.1.5.5.7.48.2";

const SHA_1 = "1.3.14.3.2.26";
/** The address of something, as a name (4.2.1.6) */
const ADDRESS = 0x86;

const TIMEOUT = 30_000;
/** Large authorities have lists of some megabytes */
const MAX_BYTES = 1 << 26;

/**
 * Ask whether a certificate was revoked. Throws if nobody answers, and gives undefined if the certificate does not say
 * whom to ask.
 */
export async function ask(
  certificate: Certificate,
  issuer: Certificate,
  send: SendRequest,
): Promise<{ proof: Proof; statement: Statement } | undefined> {
  const question = sequence(sequence(sequence(sequence(await nameIn(certificate, issuer)))));

  return firstOf(
    certificate,
    [
      ...addressesIn(certificate, ANSWERS).map(url => ({
        ...{ url, kind: "answer" as const },
        init: {
          method: "POST",
          headers: { "Content-Type": "application/ocsp-request" },
          body: source(question),
        },
      })),
      // They have all revoked ones, and are much larger
      ...listUrls(certificate).map(url => ({ url, kind: "list" as const })),
    ],
    send,
    async (bytes, { kind }) => {
      const statement = await statementIn({ kind, bytes }, certificate, issuer);

      return statement && { proof: { kind, bytes }, statement };
    },
  );
}

interface Source {
  url: string;
  init?: RequestInit;
}

/**
 * Get files about a certificate until there is one that helps. Throws what is wrong with the last one if there is none,
 * and gives undefined if there is nowhere to get them.
 */
export async function firstOf<S extends Source, T>(
  { name }: Certificate,
  sources: readonly S[],
  send: SendRequest,
  read: (file: Uint8Array, source: S) => Promise<T | undefined> | T | undefined,
): Promise<T | undefined> {
  let problem: PdfError | undefined;

  for (const item of sources) {
    try {
      const found = await read(await download(item, send), item);

      if (found !== undefined) {
        return found;
      }

      problem = new PdfError(
        "network",
        `${item.url} has nothing about "${name}" that can be trusted`,
      );
    } catch (error) {
      if (!(error instanceof PdfError)) {
        throw error;
      }

      problem = error;
    }
  }

  if (problem) {
    throw problem;
  }

  return undefined;
}

/** Where the lists are that a certificate would be in if it was revoked */
export const listUrls = (certificate: Certificate): string[] => urlsOf(listsOf(certificate));

/** Where the certificate of the one is who has issued a certificate */
export const issuerUrls = (certificate: Certificate): string[] => addressesIn(certificate, ISSUERS);

/** What a certificate is called in questions: hashes of who has issued it, and its number (RFC 6960, 4.1.1) */
async function nameIn(
  { issuer, serial }: Certificate,
  { publicKey }: Certificate,
): Promise<Uint8Array> {
  const [name, key] = await Promise.all([
    digest("SHA-1", issuer),
    digest("SHA-1", publicKey.at(1).bits),
  ]);

  // Many servers do not know any other hash, and nothing depends on it here
  return sequence(sequence(oid(SHA_1), NULL), octetString(name), octetString(key), serial);
}

const addressesIn = (certificate: Certificate, kind: string): string[] =>
  urlsOf(
    (certificate.extension(MORE)?.items ?? [])
      .filter(item => item.at(0).oid === kind)
      .map(item => item.at(1)),
  );

/** The ones that can be asked over HTTP. Others are those of directories in companies */
const urlsOf = (names: readonly Asn1[]): string[] =>
  names
    .filter(({ tag }) => tag === ADDRESS)
    .map(({ text }) => text)
    .filter(url => /^https?:\/\//i.test(url));

async function download({ url, init }: Source, send: SendRequest): Promise<Uint8Array> {
  try {
    const response = await send(
      new Request(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) }),
    );

    if (!response.ok) {
      throw new Error(`The server answers with the error ${response.status}`);
    }

    return await readAll(response);
  } catch (cause) {
    throw new PdfError("network", `${url} cannot be reached`, { cause });
  }
}

async function readAll(response: Response): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const reader = response.body?.getReader();
  let part = await reader?.read();
  let length = 0;

  while (reader && part?.value) {
    parts.push(part.value);
    length += part.value.length;

    if (length > MAX_BYTES) {
      await reader.cancel();
      throw new Error("The answer is too large");
    }

    part = await reader.read();
  }

  return concat(parts);
}
