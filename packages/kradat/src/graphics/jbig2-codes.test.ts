import { jbig2 } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { BitReader, readSymbolCodes, readTable, standardTable } from "./jbig2-codes";

const { bytes, u32 } = jbig2;

/** For each table of annex B: the first number of its lines, and their codes */
const TABLES = [
  "0:0 16:10 272:110 65808:111",
  "0:0 1:10 2:110 3:1110 11:11110 75:111110 end:111111",
  "-257:11111111 -256:11111110 0:0 1:10 2:110 3:1110 11:11110 75:1111110 end:111110",
  "1:0 2:10 3:110 4:1110 12:11110 76:11111",
  "-256:1111111 -255:1111110 1:0 2:10 3:110 4:1110 12:11110 76:111110",
  "-2049:111110 -2048:11100 -1024:1000 -512:1001 -256:1010 -128:11101 -64:11110 -32:1011 " +
    "0:00 128:010 256:011 512:1100 1024:1101 2048:111111",
  "-1025:11110 -1024:1000 -512:000 -256:1001 -128:11010 -64:11011 -32:1010 0:1011 32:11100 " +
    "64:11101 128:1100 256:001 512:010 1024:011 2048:11111",
  "-16:111111110 -15:11111100 -7:111111100 -5:11111101 -3:111111101 -2:1111100 -1:1010 0:00 " +
    "2:11010 3:111010 4:100 20:111011 22:1011 38:1100 70:11011 134:11100 262:111100 " +
    "390:1111101 646:111101 1670:111111111 end:01",
  "-32:111111110 -31:11111100 -15:111111100 -11:11111101 -7:111111101 -5:1111100 -3:1010 " +
    "-1:010 1:011 3:11010 5:111010 7:100 39:111011 43:1011 75:1100 139:11011 267:11100 " +
    "523:111100 779:1111101 1291:111101 3339:111111111 end:00",
  "-22:11111110 -21:1111010 -5:11111100 -4:1111011 -3:11000 -2:00 2:11001 3:110110 " +
    "4:1111100 5:11111101 6:01 70:11010 102:110111 134:111000 198:111001 326:111010 " +
    "582:111011 1094:111100 2118:1111101 4166:11111111 end:10",
  "1:0 2:10 4:1100 5:1101 7:11100 9:11101 13:111100 17:1111010 21:1111011 29:1111100 " +
    "45:1111101 77:1111110 141:1111111",
  "1:0 2:10 3:110 5:11100 6:11101 8:111100 10:1111010 11:1111011 13:1111100 17:1111101 " +
    "25:1111110 41:11111110 73:11111111",
  "1:0 2:100 3:1100 4:11100 5:1101 7:101 15:111010 17:111011 21:111100 29:111101 45:111110 " +
    "77:1111110 141:1111111",
  "-2:100 -1:101 0:0 1:110 2:111",
  "-25:1111110 -24:1111100 -8:111100 -4:11100 -2:1100 -1:100 0:0 1:101 2:1101 3:11101 " +
    "5:111101 9:1111101 25:1111111",
];

const readerOf = (codes: string): BitReader => new BitReader(bytes(codes));

describe("Codes in JBIG2 pictures", () => {
  it("have the tables of the specification", () => {
    for (const [i, lines] of TABLES.entries()) {
      for (const line of lines.split(" ")) {
        const [number, code] = line.split(":");

        expect(`${i + 1}: ${standardTable(i + 1).read(readerOf(code + "0".repeat(32)))}`).toBe(
          `${i + 1}: ${number === "end" ? undefined : number}`,
        );
      }
    }
  });

  it("have bits behind them, which are added or taken away", () => {
    const reader = readerOf(`10 00000011  0 1111  1111110 1 ${"0".repeat(29)}11`);

    expect(standardTable(1).read(reader)).toBe(19);
    expect(standardTable(1).read(reader)).toBe(15);
    expect(standardTable(15).read(reader)).toBe(-25 - 2 ** 31 - 3);
    expect(reader.align()).toBe(7);
  });

  it("can have tables of their own", () => {
    // Codes have two bits for their length, and three for how many bits follow
    const head = [(1 << 1) | (2 << 4), ...u32(-3), ...u32(6)];
    // One number, eight numbers, all below, and all above. The shortest code comes first
    const table = readTable(bytes(head, "10 000  01 011  11  11"));
    const zeros = "0".repeat(30);
    const reader = readerOf(`10  0 000  0 111  110 ${zeros}01  111 ${zeros}10  0 001`);

    expect(Array.from({ length: 6 }, () => table.read(reader))).toEqual([-3, -2, 5, -5, 8, -1]);

    // Two numbers, and the end
    const list = readTable(bytes([1, ...u32(0), ...u32(2)], "1 1  0  0  1"));
    const listReader = readerOf("0 1  0 0  1");

    expect([1, 2, 3].map(() => list.read(listReader))).toEqual([1, 0, undefined]);
  });

  it("can have codes for each letter", () => {
    const lengths = Array.from({ length: 35 }, () => 0);

    // Lengths of 0, 1 and 3, and runs of three kinds. All have codes of three bits
    for (const run of [0, 1, 3, 32, 33, 34]) {
      lengths[run] = 3;
    }

    const runs = lengths.map(length => length.toString(2).padStart(4, "0")).join("");
    const [none, one, three, again, some, many] = ["000", "001", "010", "011", "100", "101"];
    // The first four have no code, the next one has the shortest, then 12 have none, and four are
    // the same
    const codes = [none, some + "000", one, many + "0000001", three, again + "00"].join("");
    const reader = new BitReader(bytes(runs + codes, "0 101 111 100 0"));
    const next = readSymbolCodes(reader, 21);

    expect([1, 2, 3, 4, 5].map(() => next())).toEqual([4, 18, 20, 17, 4]);
  });

  it("can be damaged", () => {
    const table = readTable(bytes([1 << 1, ...u32(0), ...u32(1)], "10 0  00  00"));

    expect(table.read(readerOf("00"))).toBe(0);
    expect(() => table.read(readerOf("1".repeat(40)))).toThrow("means nothing");
    expect(() => table.read(readerOf("1111 1111"))).toThrow("ends too early");

    const reader = readerOf("0000 0001");

    expect(reader.bits(8)).toBe(1);
    expect(() => reader.bit()).toThrow("ends too early");
    expect(() => readTable(bytes([1, 2, 3]))).toThrow("means nothing");
    // The first letter cannot have the length of the one before
    expect(() =>
      readSymbolCodes(readerOf("0000".repeat(32) + "0001 0000 0000" + "000"), 3),
    ).toThrow("means nothing");
  });
});
