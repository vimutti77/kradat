/** Asks a server to confirm when something was there (RFC 3161). */

import { plainBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { hashId } from "./algorithms";
import { Asn1, encode, integer, octetString, sameBytes, sequence, Tag } from "./asn1";
import type { SendRequest } from "./online";
import { digest, source } from "./web-crypto";

/**
 * The source of a timestamp: the address of a server, or a function that sends a request to a
 * server and returns the answer, for servers that need a password.
 */
export type TimestampSource =
  string | URL | ((request: Uint8Array<ArrayBuffer>) => Promise<Uint8Array | ArrayBuffer>);

const TIMEOUT = 30_000;

/** More than any server is known to need, which send their certificates as well */
export const TIMESTAMP_SIZE = 16_384;

const wrongAnswer = (what: string, options?: ErrorOptions): PdfError =>
  new PdfError("network", `The timestamp server ${what}`, options);

/** Get a timestamp for some bytes. */
export async function requestTimestamp(
  data: Uint8Array,
  server: TimestampSource,
  send: SendRequest = fetch,
): Promise<Uint8Array> {
  const hash = await digest("SHA-256", data);
  const nonce = integer(crypto.getRandomValues(new Uint8Array(8)));
  const query = sequence(
    integer(1),
    sequence(hashId("SHA-256"), octetString(hash)),
    nonce,
    // The answer should have the certificates of the server
    encode(0x01, Uint8Array.of(0xff)),
  );
  const request = source(query);
  const answer =
    typeof server === "function"
      ? plainBytes(await server(request))
      : await post(server, request, send);

  return readAnswer(answer, hash, nonce);
}

async function post(
  url: string | URL,
  request: Uint8Array<ArrayBuffer>,
  send: SendRequest,
): Promise<Uint8Array> {
  let response: Response;

  try {
    response = await send(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/timestamp-query" },
        body: request,
        signal: AbortSignal.timeout(TIMEOUT),
      }),
    );
  } catch (cause) {
    throw wrongAnswer("cannot be reached", { cause });
  }

  if (!response.ok) {
    throw wrongAnswer(`answers with the error ${response.status}`);
  }

  return new Uint8Array(await response.arrayBuffer());
}

/** Take the timestamp out of the answer, if it is one for this request. */
function readAnswer(answer: Uint8Array, hash: Uint8Array, nonce: Uint8Array): Uint8Array {
  let status: number;
  let token: Asn1 | undefined;
  let parts: readonly Asn1[] = [];

  try {
    const response = Asn1.read(answer);

    status = response.at(0).at(0).integer;
    token = response.items[1];
    // What is signed is inside: a content of `SignedData`
    parts = token ? Asn1.read(token.at(1).at(0).at(2).at(1).at(0).octets).items : [];
  } catch (cause) {
    throw wrongAnswer("does not answer with a timestamp", { cause });
  }

  // 0 is granted, and 1 is granted with changes
  if (!token || status > 1) {
    throw wrongAnswer(`has refused (${status})`);
  }

  const isOurs =
    sameBytes(parts[2]?.items[1]?.octets ?? new Uint8Array(0), hash) &&
    parts.slice(3).some(({ tag, bytes }) => tag === Tag.integer && sameBytes(bytes, nonce));

  if (!isOurs) {
    throw wrongAnswer("has sent a timestamp for something else");
  }

  return token.bytes;
}
