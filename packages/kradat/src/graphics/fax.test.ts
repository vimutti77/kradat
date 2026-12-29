import { describe, expect, it } from "bun:test";

import { type DictEntries, PdfDict } from "../syntax/values";
import { decodeFax } from "./fax";

/** Decode codes that are written as bits, with spaces between them. `#` is black */
function read(
  codes: string,
  height: number,
  params: DictEntries,
): { rows: string[]; isWhole: boolean } {
  const bits = codes.replace(/\s/g, "");
  const data = Uint8Array.from(bits.match(/.{1,8}/g) ?? [], byte =>
    Number.parseInt(byte.padEnd(8, "0"), 2),
  );
  const columns = typeof params.Columns === "number" ? params.Columns : 8;
  const size = Math.ceil(columns / 8);
  const pixels = new Uint8Array(size * height).fill(0xff);

  const { isWhole } = decodeFax(data, new PdfDict(params), columns, pixels);
  const rows = Array.from({ length: height }, (_, y) =>
    Array.from({ length: columns }, (__, x) =>
      (pixels[y * size + (x >> 3)] >> (7 - (x & 7))) & 1 ? "." : "#",
    ).join(""),
  );

  return { rows, isWhole };
}

const rowsOf = (codes: string, height: number, params: DictEntries = {}): string[] =>
  read(codes, height, params).rows;

const LINE_END = "000000000001";
const PICTURE = ["........", "..###...", "..####..", "........"];
/** The same picture, where each line says how it differs from the one above */
const FROM_ABOVE = [
  // Nothing changes
  "1",
  // Two white and three black ones, and then nothing changes until the end
  "001 0111 10 1",
  // Black starts at the same place, and ends one later
  "1 011 1",
  // The black part has ended
  "0001 1",
];
const PLAIN = ["10011", "0111 10 1000", "0111 011 0111", "10011"];

describe("Fax pictures", () => {
  it("say how a line differs from the one above", () => {
    expect(rowsOf(FROM_ABOVE.join("") + LINE_END + LINE_END, 4, { K: -1 })).toEqual(PICTURE);
  });

  it("have a line on its own, with or without an end", () => {
    expect(rowsOf(PLAIN.join(""), 4)).toEqual(PICTURE);
    expect(rowsOf(PLAIN.map(line => LINE_END + line).join(""), 4)).toEqual(PICTURE);
  });

  it("have both kinds of lines", () => {
    const lines = [`1 ${PLAIN[0]}`, `0 ${FROM_ABOVE[1]}`, `1 ${PLAIN[2]}`, `0 ${FROM_ABOVE[3]}`];

    expect(rowsOf(lines.map(line => LINE_END + line).join(""), 4, { K: 4 })).toEqual(PICTURE);
  });

  it("begin each line with a new byte, if they say so", () => {
    const codes = PLAIN.map(line => line.replaceAll(" ", "")).map(line =>
      line.padEnd(Math.ceil(line.length / 8) * 8, "0"),
    );

    expect(rowsOf(codes.join(""), 4, { EncodedByteAlign: true })).toEqual(PICTURE);
  });

  it("have long lines", () => {
    // 1984 and 16 white ones; 0 white, 64 and 0 black, 1920 and 16 white
    const codes = "000000010010 101010  00110101 0000001111 0000110111 00000001101 101010";

    expect(rowsOf(codes, 2, { Columns: 2000 })).toEqual([
      ".".repeat(2000),
      "#".repeat(64) + ".".repeat(1936),
    ]);
  });

  it("can have black and white the other way round", () => {
    const flipped = PICTURE.map(row => row.replace(/./g, char => (char === "#" ? "." : "#")));

    expect(rowsOf(FROM_ABOVE.join(""), 4, { K: -1, BlackIs1: true })).toEqual(flipped);
  });

  it("are white where they are damaged or end too early", () => {
    expect(rowsOf(FROM_ABOVE.slice(0, 2).join(""), 4, { K: -1 })).toEqual([
      PICTURE[0],
      PICTURE[1],
      PICTURE[0],
      PICTURE[0],
    ]);

    // The second line has a code that does not exist, and the third one is found by its end
    const lines = [PLAIN[0], "0111 00000000 1", PLAIN[2], PLAIN[3]];

    expect(rowsOf(lines.map(line => LINE_END + line).join(""), 4)[2]).toBe(PICTURE[2]);
  });

  // It was black up to the end of the line
  it("have no black part whose end is not there", () => {
    expect(rowsOf("001 0111 10 1  1", 2, { K: -1 })).toEqual(["..###...", "........"]);
    expect(rowsOf("0111", 1)).toEqual(["........"]);
  });

  it("tell if rows are damaged or missing", () => {
    const isWhole = (lines: readonly string[], params: DictEntries = {}, height = 4): boolean =>
      read(lines.join(""), height, params).isWhole;
    const marked = PLAIN.map(line => LINE_END + line);
    const mixed = PLAIN.map(line => `${LINE_END}1${line}`);
    const pageEnd = LINE_END.repeat(6);

    expect(isWhole(FROM_ABOVE, { K: -1 })).toBe(true);
    expect(isWhole(PLAIN)).toBe(true);
    expect(isWhole([...marked, pageEnd])).toBe(true);
    expect(isWhole(mixed, { K: 4 })).toBe(true);

    expect(isWhole(FROM_ABOVE.slice(0, 2), { K: -1 })).toBe(false);
    expect(isWhole(PLAIN.slice(0, 2))).toBe(false);
    // Nothing is behind the end of the last line
    expect(isWhole([...marked.slice(0, 2), "0000", LINE_END])).toBe(false);
    expect(isWhole([marked[0], `${LINE_END} 0111 00000000 1`, marked[2], marked[3]])).toBe(false);

    // Here the size is wrong, and not the picture
    expect(isWhole([...FROM_ABOVE, LINE_END, LINE_END], { K: -1 }, 9)).toBe(true);
    expect(isWhole([...marked, pageEnd], {}, 9)).toBe(true);
  });
});
