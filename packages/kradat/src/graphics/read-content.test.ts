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

  // The rest of the page was taken for a part of the image, so nobody could find or redact the text in it
  it("finds the end of images without white space behind the data", () => {
    const runs = "\u0001EI\u00fe ";

    for (const [entries, data] of [
      ["/W 2 /H 1 /BPC 8 /CS /G", " x"],
      ["/F /AHx", "45 49 20>"],
      ["/F [/A85 /Fl]", "<~EI Q EI ~\n>"],
      ["/F /RL", `${runs}\u0080`],
      ["/F /Fl", "x\u0001EI \u00ff\u0001"],
      ["/F /Fl", "x\u0001EI and more words"],
      // The size is in the resources of the page
      ["/W 1 /H 1 /CS /Space", "\u00ff"],
    ]) {
      const [image, ...rest] = read(`BI ${entries} ID ${data}EI Q`);

      expect(image.slice(image.indexOf(":") + 2)).toBe(data);
      expect(rest).toEqual(["Q"]);
    }

    // What comes next is another image
    expect(read("BI ID \u00ffEI BI ID \u00ff\u00ff\u00ff\u00ff\u00ff\u00ff\u00ff EI")).toEqual([
      "BI : \u00ff",
      "BI : \u00ff\u00ff\u00ff\u00ff\u00ff\u00ff\u00ff",
    ]);
  });

  // The first ones were taken, so the text of `7 (a) Tj` was there for viewers only
  it("takes the last operands if there are too many, as viewers do", () => {
    expect(read("7 (a) Tj 5 /F 12 Tf 9 1 0 0 1 2 3 cm 1 q /A /B /C BDC 1 2 3 4 scn")).toEqual([
      "Tj a",
      "Tf /F 12",
      "cm 1 0 0 1 2 3",
      "q",
      "BDC /B /C",
      "scn 1 2 3 4",
    ]);
  });

  it("takes those that nothing has used if there are too few, as Firefox does", () => {
    expect(read("(a) 1 2 Td Tj 3 Td (b) unknown Tj")).toEqual([
      "Td 1 2",
      "Tj a",
      // Without the second number, `Td` does nothing
      "unknown b",
      "Tj b",
    ]);
    expect(read("(a) BI /W 1 ID x EI Tj BDC EMC")).toEqual(["BI Width: x", "Tj a", "BDC", "EMC"]);
  });

  it("finds operators without white space between them, as Firefox does", () => {
    expect(read("qQ BT(a)TjET 1 0 0 1 5 6 cm1 g 2 scnf")).toEqual([
      ...["q", "Q", "BT", "Tj a", "ET", "cm 1 0 0 1 5 6", "g 1", "scn 2", "f"],
    ]);
  });

  it("tells whether each operator has just its own operands", () => {
    const isTidy = (content: string) => readContent(bytesOf(content), () => undefined);

    for (const content of ["q 1 g Q unknown", "BI ID x EI", "1 2 scn", ""]) {
      expect([content, isTidy(content)]).toEqual([content, true]);
    }

    for (const content of ["1 q", "g", "1 unknown", "1 2 g", "q 1", "1 BI ID x EI"]) {
      expect([content, isTidy(content)]).toEqual([content, false]);
    }
  });

  it("can read very many operands", () => {
    // They were given to a function one by one, which has room for about 100,000
    expect(read(`${"1 ".repeat(300_000)}g`)).toEqual(["g 1"]);
  });
});
