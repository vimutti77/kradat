import { bytesOf, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { decryptCbc, rc2, tripleDes } from "./old-ciphers";

const hex = (digits: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(digits.match(/../g) ?? [], pair => Number.parseInt(pair, 16));

const IV = hex("0011223344556677");

// Made with OpenSSL
const SAMPLES = {
  "RC2 with 128 bits": {
    cipher: rc2(hex("000102030405060708090a0b0c0d0e0f")),
    data: "cffccf50fde40fdabf109b7c7090cb8ee2db2cad8dfa1c6140891eaf2c44d9ea",
  },
  "RC2 with 40 bits": {
    cipher: rc2(hex("0001020304")),
    data: "7e474b5bf83d6a2a4ea75ab3ed9f2e7bd45d28f0afc4f94d9f995937f18405f2",
  },
  "Triple DES with three keys": {
    cipher: tripleDes(hex("0123456789abcdef23456789abcdef01456789abcdef0123")),
    data: "7b74783dc4b50ba8995e774c54dfc90055212e52ae92ba6b39c44aa8ef5c82cb",
  },
  "Triple DES with two keys": {
    cipher: tripleDes(hex("0123456789abcdef23456789abcdef01")),
    data: "a0ec7ae4db2614aaa408976d42c23ec7b16eb070478d7dc3dbfbcfac9f530c35",
  },
};

describe("decryptCbc", () => {
  for (const [name, { cipher, data }] of Object.entries(SAMPLES)) {
    it(`opens ${name}`, () => {
      expect(textOf(decryptCbc(cipher, IV, hex(data)) as Uint8Array)).toBe(
        "The quick brown fox jumps",
      );
    });
  }

  it("follows the examples of RFC 2268", () => {
    const block = new Uint8Array(8);

    rc2(hex("88bca90e90875a7f0f79c384627bafb2"))(hex("2269552ab0f85ca6"), block);
    expect(block).toEqual(new Uint8Array(8));
    rc2(hex("3000000000000000"))(hex("30649edf9be7d2c2"), block);
    expect(block).toEqual(hex("1000000000000001"));
  });

  it("tells if the key is wrong", () => {
    const { data } = SAMPLES["RC2 with 40 bits"];

    expect(decryptCbc(rc2(bytesOf("wrong")), IV, hex(data))).toBeUndefined();
    expect(decryptCbc(rc2(bytesOf("wrong")), IV, hex(data.slice(2)))).toBeUndefined();
    expect(decryptCbc(rc2(bytesOf("wrong")), IV, new Uint8Array(0))).toBeUndefined();
  });
});
