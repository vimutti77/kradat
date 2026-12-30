import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { type DictEntries, PdfDict, PdfStream, type PdfValue } from "../syntax/values";
import { readFunction } from "./functions";

const dict = (entries: DictEntries): PdfDict => new PdfDict(entries);
const UNIT = [0, 1];

/** The numbers that a function gives, without the noise of calculating */
const run = (value: PdfValue, ...inputs: number[]): number[] =>
  readFunction(value)(inputs).map(output => Number(output.toFixed(4)));

const program = (code: string, inputs = 1, outputs = 1): PdfStream =>
  new PdfStream(
    dict({
      FunctionType: 4,
      Domain: Array.from({ length: inputs }, () => [-1000, 1000]).flat(),
      Range: Array.from({ length: outputs }, () => [-1000, 1000]).flat(),
    }),
    bytesOf(code),
  );

const between = (first: number[], last: number[], N = 1): PdfDict =>
  dict({ FunctionType: 2, Domain: UNIT, C0: first, C1: last, N });

describe("Functions", () => {
  it("go from one color to another", () => {
    expect(run(between([0, 1], [1, 0.5]), 0.5)).toEqual([0.5, 0.75]);
    expect(run(between([0], [1], 2), 0.5)).toEqual([0.25]);
    // What is outside of the domain counts as its end
    expect(run(between([0], [1]), 7)).toEqual([1]);
    expect(run(dict({ FunctionType: 2, Domain: UNIT, N: 1 }), 0.3)).toEqual([0.3]);
  });

  it("are made of others", () => {
    const both = dict({
      FunctionType: 3,
      Domain: UNIT,
      Bounds: [0.5],
      // The second one goes backwards
      Encode: [0, 1, 1, 0],
      Functions: [between([0], [1]), between([10], [20])],
    });

    expect([0, 0.25, 0.5, 0.75, 1].map(input => run(both, input)[0])).toEqual([0, 0.5, 20, 15, 10]);
  });

  it("have samples, and mix those around a place", () => {
    const samples = new PdfStream(
      dict({
        FunctionType: 0,
        Domain: [0, 1, 0, 1],
        Range: UNIT,
        Size: [2, 2],
        BitsPerSample: 8,
      }),
      // The first input changes faster
      Uint8Array.of(0, 255, 51, 102),
    );

    expect(run(samples, 1, 0)).toEqual([1]);
    expect(run(samples, 0, 1)).toEqual([0.2]);
    expect(run(samples, 0.5, 0)).toEqual([0.5]);
    expect(run(samples, 0.5, 0.5)).toEqual([0.4]);
  });

  it("have samples of any size", () => {
    const samples = (BitsPerSample: number, data: number[]) =>
      new PdfStream(
        dict({ FunctionType: 0, Domain: UNIT, Range: UNIT, Size: [2], BitsPerSample }),
        Uint8Array.from(data),
      );

    expect(run(samples(4, [0x3f]), 0)).toEqual([0.2]);
    expect(run(samples(12, [0x33, 0x3f, 0xff]), 0)).toEqual([0.2]);
    expect(run(samples(16, [0x33, 0x33, 0xff, 0xff]), 0)).toEqual([0.2]);
  });

  it("are small programs", () => {
    const cases: Array<[code: string, inputs: number[], outputs: number[]]> = [
      ["{ 2 mul 1 add }", [3], [7]],
      ["{ sub }", [3, 5], [-2]],
      ["{ exch }", [3, 5], [5, 3]],
      ["{ dup mul exch pop }", [3, 5], [25]],
      ["{ 3 1 roll }", [1, 2, 3], [3, 1, 2]],
      ["{ 3 -1 roll }", [1, 2, 3], [2, 3, 1]],
      ["{ 2 copy }", [1, 2], [1, 2, 1, 2]],
      ["{ 1 index }", [1, 2], [1, 2, 1]],
      ["{ dup 0 lt { neg } if }", [-4], [4]],
      ["{ 0.5 gt { 1 } { 2 } ifelse }", [1], [1]],
      ["{ 0.5 gt { 1 } { 2 } ifelse }", [0], [2]],
      ["{ 7 2 idiv exch 90 sin add }", [1], [3, 2]],
      ["{ % nothing\n sqrt cvi }", [10], [3]],
      ["{ 2 exp 10 mod }", [7], [9]],
      ["{ true false or not }", [], [0]],
      // A color cannot be a number that does not exist
      ["{ 0 div }", [5], [0]],
    ];

    for (const [code, inputs, outputs] of cases) {
      expect([code, run(program(code, inputs.length || 1, outputs.length), ...inputs)]).toEqual([
        code,
        outputs,
      ]);
    }
  });

  it("do not take forever if they are damaged", () => {
    const own = dict({ FunctionType: 3, Domain: UNIT, Bounds: [0.5], Encode: [0, 1, 0, 1] });

    own.set("Functions", [own, own]);

    let many: PdfDict = between([0], [1]);

    for (let i = 0; i < 60; i++) {
      many = dict({
        FunctionType: 3,
        Domain: UNIT,
        Bounds: [0.5],
        Encode: [0, 1, 0, 1],
        Functions: [many, many],
      });
    }

    expect(() => readFunction(own)).toThrow("contains itself");
    expect(run(many, 0)).toEqual([0]);
    expect(() => run(program(`{ ${"dup 50 copy ".repeat(60)} }`), 1)).toThrow("too many values");
    expect(() => run(program("{ jump }"), 1)).toThrow("no operator jump");
    expect(() => readFunction(dict({ FunctionType: 9, Domain: UNIT }))).toThrow("no type 9");
    expect(() => readFunction(null)).toThrow("domain is missing");
  });
});
