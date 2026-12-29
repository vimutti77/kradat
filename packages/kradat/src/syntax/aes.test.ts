import { describe, expect, it } from "bun:test";
import { createCipheriv } from "node:crypto";

import { decryptCbc, encryptCbc } from "./aes";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const fromHex = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, "hex"));

/** NIST SP 800-38A, F.2 */
const IV = fromHex("000102030405060708090a0b0c0d0e0f");
const PLAIN = fromHex(
  "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51" +
    "30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710",
);
const PUBLISHED = {
  "AES-128": {
    key: "2b7e151628aed2a6abf7158809cf4f3c",
    encrypted:
      "7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b2" +
      "73bed6b8e3c1743b7116e69e222295163ff1caa1681fac09120eca307586e1a7",
  },
  "AES-256": {
    key: "603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4",
    encrypted:
      "f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d" +
      "39f23369a9d9bacfa530e26304231461b2eb05e2c39be9fcda6c19078c6a9d1b",
  },
};

for (const [name, { key, encrypted }] of Object.entries(PUBLISHED)) {
  describe(name, () => {
    it("gives the published result", () => {
      expect(hex(encryptCbc(fromHex(key), IV, PLAIN))).toBe(encrypted);
      expect(hex(decryptCbc(fromHex(key), IV, fromHex(encrypted)))).toBe(hex(PLAIN));
    });

    it("gives the same as OpenSSL with other keys", () => {
      // Each byte takes every value somewhere. Not at the start of its memory, as most data of a file
      const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 151) ^ (i >> 3));
      const size = key.length / 2;

      for (let at = 1; at < 200; at++) {
        const [otherKey, iv] = [bytes.subarray(at, at + size), bytes.subarray(at + 50, at + 66)];
        const data = bytes.subarray(at + 1, at + 1 + 16 * (at % 50));
        const cipher = createCipheriv(`aes-${size * 8}-cbc`, otherKey, iv).setAutoPadding(false);
        const result = encryptCbc(otherKey, iv, data);

        expect(hex(result)).toBe(cipher.update(data, undefined, "hex"));
        expect(hex(decryptCbc(otherKey, iv, result))).toBe(hex(data));
      }
    });
  });
}
