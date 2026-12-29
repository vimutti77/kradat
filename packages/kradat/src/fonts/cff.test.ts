import { type CffSource, makeCff, makeType1 } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { CffFont, DictOp } from "./cff";
import { subsetCff } from "./cff-subset";
import { flattenCharstring } from "./charstring";
import { Type1Font } from "./type1";

/** A small number in an outline */
const n = (value: number): number => value + 139;

const [HSTEM, VSTEM, HLINETO, CALLSUBR, RETURN, ENDCHAR] = [1, 3, 6, 10, 11, 14];
const [HSTEMHM, HINTMASK, RMOVETO, HMOVETO, VSTEMHM, CALLGSUBR] = [18, 19, 21, 22, 23, 29];

const flatten = (code: number[], local: number[][] = [], global: number[][] = []) => {
  const { data, width } = flattenCharstring(Uint8Array.from(code), {
    local: local.map(subr => Uint8Array.from(subr)),
    global: global.map(subr => Uint8Array.from(subr)),
  });

  return { data: [...data], width };
};

/** The number of a subroutine as outlines write it, for fonts with less than 1240 of them */
const subr = (index: number): number => n(index - 107);

describe("outlines of CFF fonts", () => {
  it("get their subroutines put in place", () => {
    const code = [n(5), n(6), RMOVETO, subr(1), CALLSUBR, subr(0), CALLGSUBR];
    const local = [[RETURN], [n(7), subr(2), CALLSUBR, RETURN], [HLINETO, RETURN]];

    expect(flatten(code, local, [[n(8), HLINETO, ENDCHAR]])).toEqual({
      data: [n(5), n(6), RMOVETO, n(7), HLINETO, n(8), HLINETO, ENDCHAR],
      width: undefined,
    });
  });

  it("can have the width before the first operator", () => {
    expect(flatten([n(-20), n(5), HMOVETO, ENDCHAR]).width).toBe(-20);
    expect(flatten([n(5), HMOVETO, ENDCHAR]).width).toBeUndefined();
    expect(flatten([n(30), n(5), n(6), RMOVETO, ENDCHAR]).width).toBe(30);
    expect(flatten([n(9), n(1), n(2), HSTEM, n(3), n(4), VSTEM, ENDCHAR]).width).toBe(9);
    expect(flatten([n(12), ENDCHAR]).width).toBe(12);
    expect(flatten([ENDCHAR]).width).toBeUndefined();
  });

  it("have masks as long as the number of stems asks for", () => {
    // Nine stems need two bytes. The bytes of the mask look like a call
    const stems = Array.from({ length: 8 }, () => [n(1), n(2)]).flat();
    const code = [
      ...stems,
      HSTEMHM,
      n(1),
      n(2),
      HINTMASK,
      CALLSUBR,
      CALLSUBR,
      n(5),
      HMOVETO,
      ENDCHAR,
    ];

    expect(flatten(code).data).toEqual(code);

    const vertical = [n(1), n(2), HSTEMHM, n(1), n(2), VSTEMHM, HINTMASK, CALLSUBR, ENDCHAR];

    expect(flatten(vertical).data).toEqual(vertical);
  });

  it("can have numbers of every size", () => {
    const code = [28, 0x01, 0x00, 255, 0, 1, 0x80, 0, 247, 0, 251, 0, HLINETO, ENDCHAR];

    expect(flatten(code).data).toEqual(code);
    expect(flatten([28, 0xff, 0x00, n(1), HMOVETO, ENDCHAR]).width).toBe(-256);
  });

  it("do not take years if subroutines call each other again and again", () => {
    // Each of them calls the next one twice, and nothing is ever drawn
    const local = Array.from({ length: 31 }, (_, i) => [
      ...[subr(i + 1), CALLSUBR, subr(i + 1), CALLSUBR, RETURN],
    ]);

    expect(() => flatten([subr(0), CALLSUBR, ENDCHAR], local)).toThrow("an outline is too long");
  });

  it("end if a subroutine calls itself or does not exist", () => {
    expect(flatten([subr(0), CALLSUBR], [[subr(0), CALLSUBR]]).data).toEqual([ENDCHAR]);
    expect(flatten([subr(9), CALLSUBR, n(1), HMOVETO]).data).toEqual([n(1), HMOVETO, ENDCHAR]);
  });
});

const NAMED: CffSource = {
  glyphs: [
    { name: ".notdef", width: 500, outline: [ENDCHAR] },
    { name: "A", width: 620, outline: [n(20), n(5), HMOVETO, n(9), HLINETO, ENDCHAR] },
    { name: "kokaithai", width: 500, outline: [n(5), HMOVETO, subr(0), CALLSUBR, ENDCHAR] },
    { name: "B", width: 590, outline: [n(-10), n(5), HMOVETO, subr(0), CALLGSUBR, ENDCHAR] },
  ],
  groups: [{ subrs: [[n(33), HLINETO, RETURN]], nominalWidth: 600 }],
  globalSubrs: [[n(44), HLINETO, RETURN]],
};

const NUMBERED: CffSource = {
  glyphs: [
    { width: 500, outline: [ENDCHAR] },
    { width: 610, outline: [n(10), n(5), HMOVETO, subr(0), CALLSUBR, ENDCHAR] },
    { width: 710, outline: [n(10), n(5), HMOVETO, subr(0), CALLSUBR, ENDCHAR], group: 1 },
  ],
  cids: [0, 20, 1000],
  groups: [
    { subrs: [[n(33), HLINETO, RETURN]], nominalWidth: 600 },
    { subrs: [[n(66), HLINETO, RETURN]], nominalWidth: 700 },
  ],
};

describe("CFF fonts", () => {
  it("have glyphs with names", () => {
    const font = new CffFont(makeCff(NAMED));

    expect(font.name).toBe("TestCff");
    expect(font.glyphCount).toBe(4);
    expect(font.isCid).toBe(false);
    expect(font.glyphNamed("B")).toBe(3);
    expect(font.glyphOf(0x0e01)).toBe(2);
    expect(font.textOf(2)).toBe("ก");
    expect([0, 1, 2, 3].map(glyph => font.width(glyph))).toEqual([500, 620, 500, 590]);
    expect(font.metrics.bbox).toEqual([0, -200, 1000, 800]);
  });

  it("have glyphs with numbers, in groups", () => {
    const font = new CffFont(makeCff(NUMBERED));

    expect(font.isCid).toBe(true);
    expect(font.encoding).toBeUndefined();
    expect([20, 1000, 1].map(cid => font.glyphOfCid(cid))).toEqual([1, 2, 0]);
    expect([0, 1, 2].map(glyph => font.groupOf(glyph))).toEqual([0, 0, 1]);
    expect([0, 1, 2].map(glyph => font.width(glyph))).toEqual([500, 610, 710]);
  });

  it("read nothing from an empty file", () => {
    const font = new CffFont(new Uint8Array(0));

    expect(font.glyphCount).toBe(0);
    expect(font.width(0)).toBe(0);
  });
});

describe("subsets of CFF fonts", () => {
  it("have the glyphs in the given order, with numbers", () => {
    const font = new CffFont(makeCff(NAMED));
    const subset = new CffFont(subsetCff(font, [0, 3, 2, 3]));

    expect(subset.name).toBe("TestCff");
    expect(subset.isCid).toBe(true);
    expect(subset.top.get(DictOp.CidCount)?.values).toEqual([4]);
    expect([0, 1, 2, 3].map(cid => subset.glyphOfCid(cid))).toEqual([0, 1, 2, 3]);
    expect([0, 1, 2, 3].map(glyph => subset.width(glyph))).toEqual([500, 590, 500, 590]);
    expect([...subset.outline(1).data]).toEqual([n(-10), n(5), HMOVETO, n(44), HLINETO, ENDCHAR]);
    expect(subset.groups[0].subrs).toEqual([]);
  });

  it("have only the groups of their glyphs", () => {
    const font = new CffFont(makeCff(NUMBERED));
    const subset = new CffFont(subsetCff(font, [0, 2]));
    const second = new CffFont(subsetCff(font, [2]));

    expect(subset.groups.length).toBe(2);
    expect([0, 1].map(glyph => subset.width(glyph))).toEqual([500, 710]);
    expect([...subset.outline(1).data].slice(3)).toEqual([n(66), HLINETO, ENDCHAR]);
    expect(second.groups.length).toBe(1);
    expect(second.width(0)).toBe(710);
  });
});

describe("Type 1 fonts", () => {
  const source = [
    { name: ".notdef", width: 250 },
    { name: "Aacute", width: 722 },
    { name: "one", width: 500 },
  ];

  it("tell their encoding and widths", () => {
    const font = new Type1Font(makeType1(source));

    expect(font.name).toBe("TestType1");
    expect(font.encoding.slice(64, 68)).toEqual([undefined, "Aacute", "one", undefined]);
    expect(font.glyphNamed("one")).toBe(2);
    expect(font.width(1)).toBe(722);
    expect(font.textOf(1)).toBe("Á");
    expect(font.metrics.ascent).toBe(800);
  });

  it("can be in segments, as files for Windows are", () => {
    const file = makeType1(source);
    const split = file.length - 400;
    const segment = (type: number, data: Uint8Array) => [
      ...[0x80, type, data.length & 0xff, data.length >> 8, 0, 0],
      ...data,
    ];
    const font = new Type1Font(
      Uint8Array.from([
        ...segment(1, file.subarray(0, split)),
        ...segment(2, file.subarray(split)),
        ...[0x80, 3],
      ]),
    );

    expect(font.glyphCount).toBe(3);
    expect(font.width(2)).toBe(500);
  });

  it("can have the encrypted part in hex", () => {
    const file = makeType1(source);
    const start = String.fromCharCode(...file).indexOf("eexec\n") + 6;
    const hex = Array.from(file.subarray(start), byte => byte.toString(16).padStart(2, "0"));
    const font = new Type1Font(
      Uint8Array.from([
        ...file.subarray(0, start),
        ...Array.from(hex.join("").replace(/.{64}/g, "$&\n"), char => char.charCodeAt(0)),
      ]),
    );

    expect(font.width(1)).toBe(722);
  });

  it("have the standard encoding if they say so", () => {
    const text = "%!PS\n/Encoding StandardEncoding def\ncurrentfile eexec\n";
    const font = new Type1Font(Uint8Array.from(text, char => char.charCodeAt(0)));

    expect(font.encoding[0x27]).toBe("quoteright");
    // Only the one for missing glyphs
    expect(font.glyphCount).toBe(1);
    expect(font.width(1)).toBe(0);
  });
});
