import { makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { createPdf, layoutText, loadFont } from "kradat";

import { thaiBreak, type ThaiBreakOptions } from "./index";

/** Every letter is as wide as the size, but signs above and below them have no width */
const font = loadFont(
  makeTrueType([
    { name: ".notdef", width: 1000 },
    ...Array.from("กขคงจชดตทนบปผฝพฟมยรลวศสหอะาเแโใไๆ์ิีึืุู่้็ั ()1234", chars => ({
      chars,
      width: /\p{M}/u.test(chars) ? 0 : 1000,
    })),
  ]),
);

/** The lines of a text, for a width of some letters */
const linesOf = (text: string, width: number): string[] =>
  layoutText(createPdf({ plugins: [thaiBreak()] }), text, { font, fontSize: 1, width }).lines.map(
    line => line.text,
  );

const words = (text: string, options?: ThaiBreakOptions) => thaiBreak(options).findWords?.(text);

describe("thaiBreak", () => {
  it("finds words that the platform does not know", () => {
    expect(words("ซื้อครัวซองต์ที่สตาร์บัคส์")).toEqual(["ซื้อ", "ครัวซองต์", "ที่", "สตาร์บัคส์"]);
    expect(words("อัปโหลดไฟล์ผ่านแอปพลิเคชัน")).toEqual(["อัปโหลด", "ไฟล์", "ผ่าน", "แอปพลิเคชัน"]);
  });

  it("ends the lines of a document there", () => {
    // The platform allows a line to end after "จิ"
    expect(linesOf("ส่งโลจิสติกส์", 7)).toEqual(["ส่ง", "โลจิสติกส์"]);
  });

  it("leaves signs, digits and spaces to kradat", () => {
    expect(linesOf("เด็กๆ (ไทย) 1234", 5)).toEqual(["เด็กๆ ", "(ไทย) ", "1234"]);
  });

  it("keeps words whole that it is told", () => {
    const text = "อำเภอบางน้ำเปรี้ยว";

    expect(words(text)).toEqual(["อำเภอ", "บาง", "น้ำ", "เปรี้ยว"]);
    expect(words(text, { words: ["บางน้ำเปรี้ยว"] })).toEqual(["อำเภอ", "บางน้ำเปรี้ยว"]);
    // Only for the one that was told
    expect(words(text)).toHaveLength(4);
  });
});
