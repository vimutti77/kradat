import { describe, expect, it } from "bun:test";

import { ascii } from "./bytes";
import { decodeName, encodeName, END, Keyword, Reader } from "./reader";
import { PdfDict, PdfName, PdfRef, PdfString, type PdfValue } from "./values";

const target = { get: () => null };

const read = (source: string): PdfValue =>
  new Reader(ascii(source), 0, { ref: num => new PdfRef(target, num) }).value();

/** A value in a form that is easy to compare */
function plain(value: PdfValue | undefined): unknown {
  if (value instanceof PdfString) {
    return value.bytes.length === 0 ? "()" : `(${String.fromCharCode(...value.bytes)})`;
  }

  if (value instanceof PdfDict) {
    return Object.fromEntries(value.entries().map(([key, item]) => [key, plain(item)]));
  }

  return Array.isArray(value)
    ? value.map(plain)
    : value instanceof PdfName || value instanceof PdfRef
      ? value.toString()
      : value;
}

const cases = (table: Record<string, unknown>): void => {
  for (const [source, expected] of Object.entries(table)) {
    it(JSON.stringify(source), () => expect(plain(read(source))).toEqual(expected));
  }
};

describe("numbers", () => {
  cases({
    "0": 0,
    "123": 123,
    "+17": 17,
    "-98": -98,
    "34.5": 34.5,
    "-3.62": -3.62,
    "4.": 4,
    "-.002": -0.002,
    "0.1": 0.1,
    "00012": 12,
    "9007199254740991": 9007199254740991,
    "0.00000000000000000001": 1e-20,
  });

  describe("that break the rules", () => {
    cases({ "--5": -5, "+-5": -5, "5-3": 53, ".": 0, "-": 0, "-0": 0, "1.2.3": 1.2 });
  });
});

describe("names that were read before", () => {
  it("are never taken for others, also if their bytes give the same number", () => {
    // Both give 2112, because 65 × 31 + 97 is 66 × 31 + 66
    expect(plain(read("[/Aa /BB /Aa /BB]"))).toEqual(["/Aa", "/BB", "/Aa", "/BB"]);

    // More than it can remember, so that they take the places of each other
    const names = Array.from({ length: 5000 }, (_, i) => `/N${i}`);

    expect(plain(read(`[${names.join(" ")} ${names.join(" ")}]`))).toEqual([...names, ...names]);
  });

  it("are the same object as those that are made", () => {
    const long = "L".repeat(100);

    for (const name of ["Type", long]) {
      expect(read(`/${name}`)).toBe(PdfName.of(name));
      expect(read(`/${name}`)).toBe(PdfName.of(name));
    }
  });
});

describe("strings", () => {
  cases({
    "()": "()",
    "(Hello)": "(Hello)",
    "(a (nested (one)) b)": "(a (nested (one)) b)",
    "(\\(\\)\\\\)": "(()\\)",
    "(\\n\\r\\t\\b\\f\\q)": "(\n\r\t\b\fq)",
    "(\\101\\1012\\7\\0053\\400)": "(AA2\u0007\u00053\u0000)",
    "(two \\\nlines \\\r\nor \\\rmore)": "(two lines or more)",
    "(a\r\nb\rc\nd)": "(a\nb\nc\nd)",
    "<48656C6c6F>": "(Hello)",
    "<48 65\n6>": "(He`)",
    "<>": "()",
    "<4x8>": "(H)",
    "(not closed": "(not closed)",
    "<48": "(H)",
  });

  it("remembers which ones are hexadecimal", () => {
    expect((read("<41>") as PdfString).hex).toBe(true);
    expect((read("(A)") as PdfString).hex).toBe(false);
  });
});

describe("names", () => {
  cases({
    "/Name": "/Name",
    "/": "/",
    "/A#20B": "/A B",
    "/A;_$@*.!": "/A;_$@*.!",
    "/Lime#20Green/x": "/Lime Green",
    "/paired#28#29": "/paired()",
    "/#e0#b8#81": "/ก",
    "/A#": "/A#",
    "/A#4": "/A#4",
    "/A#zz": "/A#zz",
  });

  it("are the same object for the same text", () => {
    expect(read("/Same")).toBe(PdfName.of("Same"));
    expect(read("/S#61me")).toBe(PdfName.of("Same"));
  });

  it("keep bytes that are not UTF-8", () => {
    for (const bytes of [
      Uint8Array.of(0x41, 0xe9, 0xff),
      ascii("plain"),
      Uint8Array.of(0xe0, 0xb8, 0x81),
    ]) {
      expect(encodeName(decodeName(bytes))).toEqual(bytes);
    }

    expect(decodeName(Uint8Array.of(0xe9))).not.toBe(decodeName(Uint8Array.of(0xe8)));
  });
});

describe("arrays and dictionaries", () => {
  cases({
    "[]": [],
    "[1 -2/A(b)<63>true null[3]]": [1, -2, "/A", "(b)", "(c)", true, null, [3]],
    "<<>>": {},
    "<</A 1/B[2]/C<</D(e)>>>>": { A: 1, B: [2], C: { D: "(e)" } },
    "<</A null/B 1>>": { B: 1 },
    "<< /A % a comment >>\n 1 >>": { A: 1 },
    "<</A 1/A 2>>": { A: 2 },
  });

  describe("that are damaged", () => {
    cases({
      "[1 2": [1, 2],
      "<</A 1": { A: 1 },
      "<</A/B/C>>": { A: "/B" },
      "<</A>>": {},
      "<</A 1 2 /B 3>>": { A: 1, B: 3 },
      "[1 foo 2]": [1, 2],
      "<</A foo /B 2>>": { B: 2 },
      "<</A ] /B 2>>": { B: 2 },
      "[1 2 >> 3]": [1, 2],
      "[1 2 endobj 3 0 obj": [1, 2],
      "<</A 1 endobj 3 0 obj": { A: 1 },
      "<</A endobj": {},
      "<</A [1 2 /B 3>>": { A: [1, 2, "/B", 3] },
    });
  });

  it("survive nesting without end", () => {
    expect(Array.isArray(read("[".repeat(1_000_000)))).toBe(true);
    expect(read("<</A".repeat(300_000))).toBeInstanceOf(PdfDict);
  });
});

describe("references", () => {
  cases({
    "12 0 R": "12 0 R",
    "12 5 R": "12 0 R",
    "[1 0 R 2 0 R]": ["1 0 R", "2 0 R"],
    "[1 0 R/A 3 0 R]": ["1 0 R", "/A", "3 0 R"],
    "[1 2 3 0 R]": [1, 2, "3 0 R"],
    "[1 0 Rx 2]": [1, 0, 2],
    "[1 0]": [1, 0],
    "[1.5 0 R]": [1.5, 0],
    "<</A 1 0 R/B 2>>": { A: "1 0 R", B: 2 },
    "12\n0 % comment\nR": "12 0 R",
  });

  it("do not exist in page content", () => {
    const reader = new Reader(ascii("1 0 R"));

    expect([reader.next(), reader.next()]).toEqual([1, 0]);
    expect((reader.next() as Keyword).text).toBe("R");
  });
});

describe("Reader", () => {
  it("gives keywords and the end", () => {
    const reader = new Reader(ascii("BT /F1 12 Tf(x)Tj T* ' true} "));
    const found: string[] = [];

    for (let item = reader.next(); item !== END; item = reader.next()) {
      if (item instanceof Keyword) {
        found.push(item.text);
      }
    }

    expect(found).toEqual(["BT", "Tf", "Tj", "T*", "'", "}"]);
    expect(reader.next()).toBe(END);
    expect(reader.value()).toBeNull();
  });

  it("reads digits and fixed text at its position", () => {
    const reader = new Reader(ascii("12 obj"));

    expect(reader.integer()).toBe(12);
    expect(reader.integer()).toBeUndefined();
    expect(reader.take("obj")).toBe(false);
    reader.skipSpace();
    expect(reader.take("obj")).toBe(true);
    expect(reader.pos).toBe(6);
  });
});
