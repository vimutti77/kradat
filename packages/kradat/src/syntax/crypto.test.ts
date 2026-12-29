import { describe, expect, it } from "bun:test";
import nodeCrypto from "node:crypto";

import * as aes from "./aes";
import * as crypto from "./crypto";
import * as hashes from "./hashes";

const data = Uint8Array.from({ length: 48_000 }, (_, i) => (i * 151) ^ (i >> 3));
const iv = data.subarray(100, 116);

describe("crypto", () => {
  it("gives the same with the runtime as with our own code", () => {
    for (const length of [0, 16, 48_000]) {
      const part = data.subarray(0, length);

      for (const key of [data.subarray(200, 216), data.subarray(200, 232)]) {
        const encrypted = crypto.encryptCbc(key, iv, part);

        expect(encrypted).toEqual(aes.encryptCbc(key, iv, part));
        expect(crypto.decryptCbc(key, iv, encrypted)).toEqual(part);
        expect(aes.decryptCbc(key, iv, encrypted)).toEqual(part);
      }

      for (const name of ["md5", "sha256", "sha384", "sha512"] as const) {
        expect(crypto[name](part)).toEqual(hashes[name](part));
      }
    }
  });

  it("has MD5 where the runtime forbids it", () => {
    const { createHash } = nodeCrypto;
    let calls = 0;

    nodeCrypto.createHash = () => {
      calls++;
      throw new Error("error:0308010C:digital envelope routines::unsupported");
    };

    try {
      expect(crypto.md5(data)).toEqual(hashes.md5(data));
      expect(calls).toBe(1);
    } finally {
      nodeCrypto.createHash = createHash;
    }
  });

  // A `Buffer` has a `slice` that gives no copy, and can be a small part of a large buffer
  it("gives plain bytes that take no more memory than they need", () => {
    const key = data.subarray(0, 16);

    for (const length of [32, 48_000]) {
      const part = data.subarray(0, length);

      for (const bytes of [
        crypto.encryptCbc(key, iv, part),
        crypto.decryptCbc(key, iv, part),
        crypto.md5(part),
        crypto.sha256(part),
        crypto.sha384(part),
        crypto.sha512(part),
      ]) {
        expect(bytes.constructor).toBe(Uint8Array);
        expect(bytes.buffer.byteLength).toBe(bytes.length);
      }
    }
  });
});
