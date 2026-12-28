import { describe, expect, it } from "bun:test";

import {
  deref,
  isName,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
} from "./values";

const objects: Record<number, PdfValue> = { 1: 42, 3: PdfName.of("Three"), 4: [1, 2] };
const document = { get: (num: number): PdfValue => objects[num] ?? null };
const ref = (num: number): PdfRef => new PdfRef(document, num);

objects[2] = ref(1);
objects[5] = [ref(1), 2];
objects[6] = ref(7);
objects[7] = ref(6);

describe("deref", () => {
  it("follows references, also to other references", () => {
    expect(deref(ref(1))).toBe(42);
    expect(deref(ref(2))).toBe(42);
    expect(ref(2).value).toBe(42);
    expect(deref(5)).toBe(5);
  });

  it("gives null for what is missing or goes in circles", () => {
    expect(deref(undefined)).toBeNull();
    expect(deref(ref(99))).toBeNull();
    expect(deref(ref(6))).toBeNull();
  });
});

describe("PdfDict", () => {
  const dict = new PdfDict({
    Number: ref(1),
    Name: ref(3),
    Numbers: ref(5),
    Text: PdfString.ofText("ก"),
    Bool: false,
    Dict: new PdfDict({ A: 1 }),
    Stream: new PdfStream(new PdfDict({ B: 2 }), new Uint8Array(0)),
    Missing: ref(99),
    Nothing: null,
  });

  it("follows references", () => {
    expect(dict.number("Number")).toBe(42);
    expect(dict.name("Name")).toBe("Three");
    expect(dict.numbers("Numbers")).toEqual([42, 2]);
    expect(dict.text("Text")).toBe("ก");
    expect(dict.bool("Bool")).toBe(false);
    expect(dict.dict("Dict")?.number("A")).toBe(1);
    expect(dict.dict("Stream")?.number("B")).toBe(2);
    expect(dict.ref("Number")?.num).toBe(1);
    expect(dict.ref("Bool")).toBeUndefined();
  });

  it("gives undefined for another type, or for nothing", () => {
    expect(dict.number("Name")).toBeUndefined();
    expect(dict.name("Number")).toBeUndefined();
    expect(dict.numbers("Text")).toBeUndefined();
    expect(dict.get("Missing")).toBeUndefined();
    expect(dict.get("Unknown")).toBeUndefined();
    expect(dict.stream("Dict")).toBeUndefined();
  });

  it("has no null entries", () => {
    expect(dict.has("Nothing")).toBe(false);

    const copy = dict.clone().set("Number", null).set("Name", undefined);

    expect(copy.has("Number")).toBe(false);
    expect(copy.has("Name")).toBe(false);
    expect(copy.size).toBe(dict.size - 2);
    expect(dict.has("Number")).toBe(true);
  });
});

describe("PdfStream", () => {
  it("forgets the filters of its old data", () => {
    const stream = new PdfStream(
      new PdfDict({ Filter: PdfName.of("LZWDecode"), DecodeParms: new PdfDict(), A: 1 }),
      new Uint8Array(1),
    );

    stream.setData(new Uint8Array(2), "FlateDecode");
    expect(stream.dict.name("Filter")).toBe("FlateDecode");

    stream.setData(new Uint8Array(3));
    expect(stream.data).toHaveLength(3);
    expect(stream.dict.keys()).toEqual(["A"]);
  });
});

describe("isName", () => {
  it("compares the text of a name", () => {
    expect(isName(PdfName.of("Page"), "Page")).toBe(true);
    expect(isName(ref(3), "Three")).toBe(true);
    expect(isName(PdfString.ofText("Page"), "Page")).toBe(false);
  });
});
