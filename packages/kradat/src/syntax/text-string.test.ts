import { describe, expect, it } from "bun:test";

import { ascii } from "./bytes";
import { decodeText, encodeText } from "./text-string";

describe("text strings", () => {
  it("take one byte for each character if they can", () => {
    expect(encodeText("Café • €")).toEqual(
      Uint8Array.from([...ascii("Caf\xe9 "), 0x80, 0x20, 0xa0]),
    );
  });

  it("come back as they were", () => {
    for (const text of [
      "",
      "plain",
      "Café • € ﬁ ž",
      "ภาษาไทย",
      "emoji 😀",
      "þÿ",
      "ÿþ",
      "line\nend\t",
    ]) {
      expect(decodeText(encodeText(text))).toBe(text);
    }
  });

  it("can be UTF-16 of both kinds, or UTF-8", () => {
    expect(decodeText(Uint8Array.of(0xfe, 0xff, 0x0e, 0x01))).toBe("ก");
    expect(decodeText(Uint8Array.of(0xff, 0xfe, 0x01, 0x0e))).toBe("ก");
    expect(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0xe0, 0xb8, 0x81))).toBe("ก");
  });

  it("lose the language codes inside of them", () => {
    const mark = [0x00, 0x1b];

    expect(
      decodeText(
        Uint8Array.from([0xfe, 0xff, ...mark, 0, 0x65, 0, 0x6e, ...mark, 0, 0x48, 0, 0x69]),
      ),
    ).toBe("Hi");
    expect(decodeText(Uint8Array.from([0xfe, 0xff, 0, 0x48, ...mark, 0, 0x69]))).toBe("H\u001bi");
  });
});
