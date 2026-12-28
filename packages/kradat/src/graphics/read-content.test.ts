import { bytesOf, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfStream } from "../syntax/values";
import { readContent } from "./read-content";

const read = (content: string): string[] => {
  const operations: string[] = [];

  readContent(bytesOf(content), (operator, operands) => {
    const [first] = operands;

    operations.push(
      first instanceof PdfStream
        ? `${operator} ${first.dict.keys().join(" ")}: ${textOf(first.data)}`
        : [operator, ...operands.map(String)].join(" "),
    );
  });

  return operations;
};

describe("readContent", () => {
  it("gives operators with their operands", () => {
    expect(read("q 1 0 0 1 5.5 -3 cm /F1 12 Tf% comment\nT* Q")).toEqual([
      "q",
      "cm 1 0 0 1 5.5 -3",
      "Tf /F1 12",
      "T*",
      "Q",
    ]);
  });

  it("tells where each operation is", () => {
    const bytes = bytesOf("q  1 g % comment\n(a) Tj");
    const parts: string[] = [];

    readContent(bytes, (_operator, _operands, start, end) => {
      parts.push(textOf(bytes.subarray(start, end)));
    });

    // Together they are all of the content, so that parts of it can be left out
    expect(parts.join("")).toBe(textOf(bytes));
    expect(parts.map(part => part.trim())).toEqual(["q", "1 g", "% comment\n(a) Tj"]);
  });

  it("reads images inside of the content", () => {
    // The size is known, so letters in the data do not matter
    expect(read("BI /W 4 /H 2 /BPC 8 /CS /G ID a EI bEI \nEI Q")).toEqual([
      "BI Width Height BitsPerComponent ColorSpace: a EI bEI",
      "Q",
    ]);
  });

  it("finds the end of images that are compressed", () => {
    expect(read("BI /W 1 /H 1 /F /Fl ID x\u0001 EI \u0002\u00ff\u0001 y\nEI\nQ")).toEqual([
      "BI Width Height Filter: x\u0001 EI \u0002\u00ff\u0001 y",
      "Q",
    ]);
    expect(read("BI /W 1 /H 1 /F /Fl ID abc")).toEqual(["BI Width Height Filter: abc"]);
  });
});
