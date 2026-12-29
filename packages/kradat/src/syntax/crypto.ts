/**
 * Encryption and hashes with what the runtime has built in, or else with our own.
 *
 * Node.js and Bun have OpenSSL or something like it, which is several times as fast as `aes.ts` and
 * `hashes.ts`. Browsers only have `crypto.subtle`. It gives its results later, but opening a file does
 * not wait for anything.
 */

import * as aes from "./aes";
import { plainBytes } from "./bytes";
import * as hashes from "./hashes";

/** Not imported, because browsers do not have it */
const native = globalThis.process?.getBuiltinModule?.("node:crypto");

const cipherOf = (key: Uint8Array): string => `aes-${key.length * 8}-cbc`;

/** AES in CBC mode, without padding: the length of the data has to be a multiple of 16. */
export function encryptCbc(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  if (!native) {
    return aes.encryptCbc(key, iv, data);
  }

  // Without padding, it keeps nothing back for `final()`
  return plainBytes(
    native.createCipheriv(cipherOf(key), key, iv).setAutoPadding(false).update(data),
  );
}

/** The other way around. If there is padding, it is still at the end. */
export function decryptCbc(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  if (!native) {
    return aes.decryptCbc(key, iv, data);
  }

  return plainBytes(
    native.createDecipheriv(cipherOf(key), key, iv).setAutoPadding(false).update(data),
  );
}

export function md5(data: Uint8Array): Uint8Array {
  try {
    if (native) {
      return plainBytes(native.createHash("md5").update(data).digest());
    }
  } catch {
    // Computers that follow FIPS 140 forbid it, because it is not safe. But PDF asks for it
  }

  return hashes.md5(data);
}

export const sha256 = (data: Uint8Array): Uint8Array =>
  native ? plainBytes(native.createHash("sha256").update(data).digest()) : hashes.sha256(data);

export const sha384 = (data: Uint8Array): Uint8Array =>
  native ? plainBytes(native.createHash("sha384").update(data).digest()) : hashes.sha384(data);

export const sha512 = (data: Uint8Array): Uint8Array =>
  native ? plainBytes(native.createHash("sha512").update(data).digest()) : hashes.sha512(data);
