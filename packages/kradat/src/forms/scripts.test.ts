/** Scripts that say which fields a total is made of. */

import { describe, expect, it } from "bun:test";

import { readCalculation, writeCalculation } from "./scripts";

const fieldsIn = (script: string) => readCalculation(script)?.fields;

describe("The script of a total", () => {
  it("has the names of the fields in several ways", () => {
    const names = ["a", "b.c"];

    expect(readCalculation('AFSimple_Calculate("SUM", new Array("a", "b.c"));')).toEqual({
      kind: "SUM",
      fields: names,
    });
    expect(fieldsIn("\n AFSimple_Calculate ( 'MAX' , [ 'a','b.c' ] ) ;; ")).toEqual(names);
    expect(fieldsIn('AFSimple_Calculate("PRD", "a, b.c")')).toEqual(names);
    expect(fieldsIn('AFSimple_Calculate("SUM", new Array())')).toEqual([]);
    expect(fieldsIn('AFSimple_Calculate("SUM", ["\\u0e01 \\"x\\"", "\\x41, )"])')).toEqual([
      'ก "x"',
      "A, )",
    ]);
  });

  it("is only known if it does nothing else", () => {
    for (const script of [
      ...["", ";", "AFSimple_Calculate", "AFSimple_Calculate()", 'AFSimple_Calculate("SUM")'],
      'AFSimple_Calculate("SUM", names)',
      'AFSimple_Calculate("SUM", new Array("a", b))',
      'AFSimple_Calculate("SUM", new Array("a" "b"))',
      'AFSimple_Calculate("SUM", new Array("a")',
      'AFSimple_Calculate("SUM", ["a"); event.value *= 2',
      'AFSimple_Calculate("SUM", ["a"]); event.value *= 2;',
      'if (x) AFSimple_Calculate("SUM", ["a"]);',
      'AFSimple_Calculate("SUM", ["a"].concat(["b"]));',
    ]) {
      expect(readCalculation(script)).toBeUndefined();
    }
  });

  it("is read as it was written", () => {
    const calculation = { kind: "SUM", fields: ["a (2)", 'say "ก"\\', "it's\n"] };

    expect(readCalculation(writeCalculation(calculation))).toEqual(calculation);
  });
});
