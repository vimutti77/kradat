/** The cryptography of the platform (Web Crypto), which does all of the work here. */

import { PdfError } from "../syntax/errors";

/** The hash algorithm of a signature */
export type HashName = "SHA-256" | "SHA-384" | "SHA-512";
/** Old signatures have SHA-1, which nobody should use for new ones */
export type AnyHash = HashName | "SHA-1";

/** `crypto.subtle` of the platform. */
export function subtle(): SubtleCrypto {
  const known = globalThis.crypto?.subtle as SubtleCrypto | undefined;

  if (!known) {
    throw new PdfError(
      "unsupported",
      "There is no crypto.subtle here. Browsers have it only on pages with HTTPS, and on localhost",
    );
  }

  return known;
}

/** The same bytes in the way Web Crypto takes them. Memory that others can change is copied. */
export const source = ({ buffer, byteOffset, length }: Uint8Array): Uint8Array<ArrayBuffer> =>
  buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, byteOffset, length)
    : new Uint8Array(buffer, byteOffset, length).slice();

export const digest = async (hash: AnyHash, data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await subtle().digest(hash, source(data)));
