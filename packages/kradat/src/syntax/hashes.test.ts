import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";

import * as hashes from "./hashes";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** Of "abc": RFC 1321, A.5, and the examples of NIST for FIPS 180-4 */
const PUBLISHED = {
  md5: "900150983cd24fb0d6963f7d28e17f72",
  sha1: "a9993e364706816aba3e25717850c26c9cd0d89d",
  sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  sha384:
    "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed" +
    "8086072ba1e7cc2358baeca134c825a7",
  sha512:
    "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a" +
    "2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
};

for (const name of Object.keys(PUBLISHED) as Array<keyof typeof PUBLISHED>) {
  const hash = hashes[name];

  describe(name, () => {
    it("gives the published result", () => {
      expect(hex(hash(bytesOf("abc")))).toBe(PUBLISHED[name]);
    });

    it("gives the same as OpenSSL for every length around the ends of blocks", () => {
      // Not at the start of its memory, as most data of a file
      const data = Uint8Array.from({ length: 401 }, (_, i) => (i * 151) ^ (i >> 3)).subarray(1);
      const wrong = Array.from({ length: 401 }, (_, length) => length).filter(
        length =>
          hex(hash(data.subarray(0, length))) !==
          createHash(name).update(data.subarray(0, length)).digest("hex"),
      );

      expect(wrong).toEqual([]);
    });

    it("leaves the data as it is", () => {
      const data = new Uint8Array(200).fill(7);

      hash(data);

      expect(data).toEqual(new Uint8Array(200).fill(7));
    });
  });
}

// The length in bits needs more than 32 of them
it("counts more than 512 MB", () => {
  const data = new Uint8Array(2 ** 29 + 1);

  expect(hex(hashes.md5(data))).toBe(createHash("md5").update(data).digest("hex"));
  // Two seconds, but much more while something else keeps the computer busy
}, 60_000);
