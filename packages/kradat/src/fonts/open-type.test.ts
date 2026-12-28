import {
  coverage,
  type GlyphSource,
  joinTables,
  type LookupSource,
  makeLayoutTable,
  subtable,
  trueTypeTables,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { u16 } from "./binary";
import { OpenTypeShaper } from "./open-type";
import { TrueTypeFont } from "./truetype";

const GLYPHS: GlyphSource[] = [
  { name: ".notdef", width: 500 },
  { name: "f", chars: "f", width: 300 },
  { name: "i", chars: "i", width: 200 },
  { name: "fi", width: 450 },
  { name: "a", chars: "a", width: 500 },
  { name: "acute", chars: "\u0301", width: 0 },
  { name: "dot", chars: "\u0323", width: 100 },
  { name: "alt", width: 550 },
  { name: "joiner", chars: "\u200d", width: 0 },
  { name: "ko", chars: "ก", width: 600 },
  { name: "aa", chars: "า", width: 400 },
  { name: "ring", chars: "\u0e4d", width: 0 },
  { name: "tho", chars: "\u0e49", width: 0 },
];
const [F, I, FI, A, ACUTE, DOT, ALT] = [1, 2, 3, 4, 5, 6, 7];
const [KO, AA, RING, THO] = [9, 10, 11, 12];

/** Letters are 1, ligatures 2 and marks 3 */
const GDEF = subtable(
  1,
  0,
  [
    ...[2, 4].flatMap(u16),
    ...[F, I, 1].flatMap(u16),
    ...[FI, FI, 2].flatMap(u16),
    ...[A, A, 1].flatMap(u16),
    ...[ACUTE, DOT, 3].flatMap(u16),
  ],
  0,
  0,
  0,
);

const IGNORE_MARKS = 0x08;

interface FontSource {
  script?: string;
  gsub?: LookupSource[];
  gpos?: LookupSource[];
  /** The feature that starts all of the lookups. Defaults to `liga` and `kern` */
  feature?: string;
  /** Lookups that only others start */
  hidden?: number;
  tables?: Record<string, number[]>;
}

function shaperOf({ script = "latn", gsub, gpos, feature, hidden = 0, tables }: FontSource) {
  const table = (name: string, lookups: LookupSource[]) =>
    makeLayoutTable(
      script,
      { [feature ?? name]: [...lookups.keys()].slice(0, lookups.length - hidden) },
      lookups,
    );
  const file = joinTables({
    ...trueTypeTables(GLYPHS),
    ...(gsub && { GSUB: table("liga", gsub) }),
    ...(gpos && { GPOS: table("kern", gpos) }),
    GDEF,
    ...tables,
  });

  return new OpenTypeShaper(TrueTypeFont.read(file));
}

/** The glyphs for a text, with their place if it differs from the usual one */
const shape = (source: FontSource, text: string, features = {}) =>
  shaperOf(source)
    .shape(text, features)
    .map(({ glyph, x, y }) =>
      x === undefined && y === undefined ? glyph : [glyph, x ?? 0, y ?? 0],
    );

const LIGATURE: LookupSource = {
  type: 4,
  flags: IGNORE_MARKS,
  // f + i
  subtables: [subtable(1, coverage(F), 1, subtable(1, [FI, 2, I].flatMap(u16)))],
};
const SINGLE: LookupSource = { type: 1, subtables: [subtable(2, coverage(A), 1, ALT)] };

describe("Replacing glyphs", () => {
  it("joins letters", () => {
    const glyphs = shaperOf({ gsub: [LIGATURE] }).shape("afia");

    expect(glyphs.map(({ glyph, text }) => [glyph, text])).toEqual([
      [A, "a"],
      [FI, "fi"],
      [A, "a"],
    ]);
    expect(shape({ gsub: [LIGATURE] }, "fi", { liga: false })).toEqual([F, I]);
    // The character between them keeps them apart
    expect(shape({ gsub: [LIGATURE] }, "f\u200ci")).toEqual([F, I]);
  });

  it("joins letters with marks between them, and keeps the text in its order", () => {
    const glyphs = shaperOf({ gsub: [LIGATURE] }).shape("f\u0301ia");

    expect(glyphs.map(({ glyph, text }) => [glyph, text])).toEqual([
      [FI, "f\u0301i"],
      [ACUTE, ""],
      [A, "a"],
    ]);
  });

  it("has other forms of a letter, if they are asked for", () => {
    const source = { gsub: [SINGLE], feature: "smcp" };

    expect(shape(source, "a")).toEqual([A]);
    expect(shape(source, "a", { smcp: true })).toEqual([ALT]);
    // The first one of a list
    expect(
      shape(
        { gsub: [{ type: 3, subtables: [subtable(1, coverage(A), 1, [2, ALT, F].flatMap(u16))] }] },
        "a",
      ),
    ).toEqual([ALT]);
    // By a number to add
    expect(shape({ gsub: [{ type: 1, subtables: [subtable(1, coverage(A), 3)] }] }, "a")).toEqual([
      ALT,
    ]);
  });

  it("divides a letter", () => {
    const glyphs = shaperOf({
      gsub: [
        { type: 2, subtables: [subtable(1, coverage(FI), 1, [2, F, I].flatMap(u16))] },
        LIGATURE,
      ],
    }).shape("fi");

    // Lookups take turns in the order of the font: at the first one, there is no ligature yet
    expect(glyphs.map(({ glyph }) => glyph)).toEqual([FI]);
    expect(
      shaperOf({
        gsub: [
          LIGATURE,
          { type: 2, subtables: [subtable(1, coverage(FI), 1, [2, F, I].flatMap(u16))] },
        ],
      })
        .shape("fi")
        .map(({ glyph, text }) => [glyph, text]),
    ).toEqual([
      [F, "fi"],
      [I, ""],
    ]);
  });

  it("looks at the letters around", () => {
    const actions = [0, 1];
    const cases: Array<[string, LookupSource]> = [
      // "f a" by glyphs, by classes, and by lists of glyphs
      [
        "glyphs",
        {
          type: 5,
          subtables: [subtable(1, coverage(F), 1, subtable(1, [2, 1, A, 1, 1].flatMap(u16)))],
        },
      ],
      [
        "classes",
        {
          type: 5,
          subtables: [
            subtable(
              ...[2, coverage(F), [2, 2, F, F, 1, A, A, 2].flatMap(u16)],
              ...[2, 0, subtable(1, [2, 1, 2, 1, 1].flatMap(u16))],
            ),
          ],
        },
      ],
      ["lists", { type: 5, subtables: [subtable(3, 2, 1, coverage(F), coverage(A), 1, 1)] }],
      // "a" behind "f" and in front of "i"
      [
        "chained glyphs",
        {
          type: 6,
          subtables: [
            subtable(1, coverage(A), 1, subtable(1, [1, F, 1, 1, I, 1, ...actions].flatMap(u16))),
          ],
        },
      ],
      [
        "chained classes",
        {
          type: 6,
          subtables: [
            subtable(
              ...[2, coverage(A), [2, 1, F, F, 7].flatMap(u16), [2, 1, A, A, 1].flatMap(u16)],
              ...[[2, 1, I, I, 9].flatMap(u16), 2, 0],
              subtable(1, [1, 7, 1, 1, 9, 1, ...actions].flatMap(u16)),
            ),
          ],
        },
      ],
      [
        "chained lists",
        {
          type: 6,
          subtables: [subtable(3, 1, coverage(F), 1, coverage(A), 1, coverage(I), 1, ...actions)],
        },
      ],
    ];

    for (const [name, lookup] of cases) {
      const source = { gsub: [lookup, SINGLE], hidden: 1 };

      expect([name, shape(source, "fai")]).toEqual([name, [F, ALT, I]]);
      expect([name, shape(source, "iaf")]).toEqual([name, [I, A, F]]);
    }
  });

  it("goes on behind glyphs that another lookup joined", () => {
    // "f i" becomes a ligature, and "a" behind it another form
    const context: LookupSource = {
      type: 5,
      subtables: [subtable(3, 3, 2, coverage(F), coverage(I), coverage(A), ...[0, 1], ...[1, 2])],
    };

    expect(shape({ gsub: [context, LIGATURE, SINGLE], hidden: 2 }, "fiafia")).toEqual([
      FI,
      ALT,
      FI,
      ALT,
    ]);
  });

  it("can go backwards", () => {
    // "a" in front of the other form becomes that form, too
    const reverse: LookupSource = {
      type: 8,
      subtables: [subtable(1, coverage(A), 0, 1, coverage(ALT, I), 1, ALT)],
    };

    expect(shape({ gsub: [reverse] }, "aaai")).toEqual([ALT, ALT, ALT, I]);
    expect(shape({ gsub: [reverse] }, "aaaf")).toEqual([A, A, A, F]);
  });

  it("finds subtables that are far away", () => {
    const [single] = SINGLE.subtables;

    expect(
      shape({ gsub: [{ type: 7, subtables: [[...[1, 1, 0, 8].flatMap(u16), ...single]] }] }, "a"),
    ).toEqual([ALT]);
  });

  it("does not show the character that joins pictures", () => {
    expect(shape({}, "a\u200da")).toEqual([A, A]);
  });

  it("does not end up in a circle", () => {
    const circle: LookupSource = { type: 5, subtables: [subtable(3, 1, 1, coverage(A), 0, 0)] };

    expect(shape({ gsub: [circle] }, "a")).toEqual([A]);
  });
});

describe("Placing glyphs", () => {
  const advances = (source: FontSource, text: string, features = {}) =>
    shaperOf(source)
      .shape(text, features)
      .map(({ advance }) => advance);
  const anchor = (x: number, y: number): number[] => [1, x, y & 0xffff].flatMap(u16);
  const ACUTE_ON = (type: number, target: number, place: number[]): LookupSource => ({
    type,
    subtables: [
      subtable(1, coverage(ACUTE), coverage(target), 1, subtable(1, 0, anchor(-100, 500)), place),
    ],
  });

  it("moves pairs of letters", () => {
    const byGlyph: LookupSource = {
      type: 2,
      subtables: [subtable(1, coverage(F), 4, 0, 1, [1, A, -50 & 0xffff].flatMap(u16))],
    };
    const byClass: LookupSource = {
      type: 2,
      subtables: [
        subtable(
          ...[2, coverage(F), 4, 0, [2, 1, F, F, 1].flatMap(u16), [2, 1, A, A, 1].flatMap(u16)],
          ...[2, 2, 0, 0, 0, -50 & 0xffff],
        ),
      ],
    };

    expect(advances({ gpos: [byGlyph] }, "fafi")).toEqual([250, 500, 300, 200]);
    expect(advances({ gpos: [byClass] }, "fafi")).toEqual([250, 500, 300, 200]);
    expect(advances({ gpos: [byGlyph] }, "fa", { kern: false })).toEqual([300, 500]);
  });

  it("moves single glyphs", () => {
    const lookup: LookupSource = { type: 1, subtables: [subtable(1, coverage(A), 7, 10, 20, 30)] };
    const [glyph] = shaperOf({ gpos: [lookup] }).shape("a", {});

    expect(glyph).toEqual({ glyph: A, text: "a", x: 10, y: 20, advance: 530 });
  });

  it("puts marks on letters", () => {
    const source = { gpos: [ACUTE_ON(4, A, subtable(1, anchor(250, 600)))], feature: "mark" };

    // Behind the letter, which is 500 wide
    expect(shape(source, "a\u0301")).toEqual([A, [ACUTE, 250 + 100 - 500, 100]]);
    // Marks between them do not matter
    expect(shape(source, "a\u0323\u0301")).toEqual([A, DOT, [ACUTE, -150, 100]]);
    expect(shape(source, "i\u0301")).toEqual([I, ACUTE]);
  });

  it("puts marks on the right letter of a ligature", () => {
    const source = {
      gpos: [ACUTE_ON(5, FI, subtable(1, subtable(2, anchor(100, 700), anchor(300, 600))))],
      feature: "mark",
      tables: { GSUB: makeLayoutTable("latn", { liga: [0] }, [LIGATURE]) },
    };

    expect(shape(source, "f\u0301i")).toEqual([FI, [ACUTE, 200 - 450, 200]]);
    expect(shape(source, "fi\u0301")).toEqual([FI, [ACUTE, 400 - 450, 100]]);
  });

  it("puts marks on marks", () => {
    const source = {
      gpos: [
        // The dot on the letter, and the accent on the dot
        {
          type: 4,
          subtables: [
            subtable(
              1,
              coverage(DOT),
              coverage(A),
              1,
              subtable(1, 0, anchor(0, 0)),
              subtable(1, anchor(40, 50)),
            ),
          ],
        },
        ACUTE_ON(6, DOT, subtable(1, anchor(10, 520))),
      ],
      feature: "mark",
    };

    expect(shape(source, "a\u0323\u0301")).toEqual([
      A,
      [DOT, 40 - 500, 50],
      [ACUTE, 40 - 500 + 110, 70],
    ]);
  });

  it("knows the kerning of old fonts", () => {
    const pairs = [F * 0x10000 + A, -80];
    const table = (header: number[]) => [
      ...header,
      ...[1, 0, 0, 0, pairs[0] >> 16, pairs[0] & 0xffff, pairs[1] & 0xffff].flatMap(u16),
    ];
    const windows = table([0, 1, 0, 20, 1].flatMap(u16));
    const apple = table([1, 0, 0, 1, 0, 22, 0, 0].flatMap(u16));

    expect(advances({ tables: { kern: windows } }, "fa")).toEqual([220, 500]);
    expect(advances({ tables: { kern: apple } }, "fa")).toEqual([220, 500]);
    // Marks do not come between two letters
    expect(advances({ tables: { kern: windows } }, "f\u0301a")).toEqual([220, 0, 500]);
  });

  it("puts marks back over the letter if the font does not place them", () => {
    // This one is 100 wide
    expect(shape({}, "a\u0323a")).toEqual([A, [DOT, -100, 0], A]);
  });
});

describe("Characters", () => {
  it("are made of others if the font has only those", () => {
    const glyphs = shaperOf({}).shape("áa");

    expect(glyphs.map(({ glyph, text }) => [glyph, text])).toEqual([
      [A, "á"],
      [ACUTE, ""],
      [A, "a"],
    ]);
  });

  it("put the ring of the Thai vowel am below the tone mark", () => {
    const glyphs = shaperOf({}).shape("ก้ำ");

    expect(glyphs.map(({ glyph, text }) => [glyph, text])).toEqual([
      [KO, "ก"],
      [RING, "้ำ"],
      [THO, ""],
      [AA, ""],
    ]);
  });

  it("need a plugin where a font cannot tell the rules", () => {
    expect(() => shaperOf({}).shape("aب")).toThrow("needs a plugin");
  });

  it("follow the rules of their own writing system", () => {
    // Only for Thai
    const source = { gsub: [SINGLE], script: "thai" };

    expect(shape(source, "a")).toEqual([A]);
    expect(shape({ ...source, script: "DFLT" }, "a")).toEqual([ALT]);
  });
});

describe("Thai in old fonts", () => {
  const chars =
    "กปฎญฐ\u0e31\u0e34\u0e35\u0e38\u0e48\u0e49\uf70f\uf70a\uf70b\uf702\uf705\uf706\uf710\uf714\uf718";
  const font = TrueTypeFont.read(
    joinTables(
      trueTypeTables([
        { name: ".notdef", width: 0 },
        ...Array.from(chars, (char, i) => ({ name: `g${i}`, chars: char, width: 500 })),
      ]),
    ),
  );
  const shaper = new OpenTypeShaper(font);
  const forms = (text: string) =>
    shaper
      .shape(text)
      .map(({ glyph }) => Array.from(chars)[glyph - 1])
      .map(char => (char >= "\uf700" ? char.charCodeAt(0).toString(16) : char));

  it("has other forms of the signs around a letter", () => {
    // Low, if there is no vowel
    expect(forms("ก่")).toEqual(["ก", "f70a"]);
    expect(forms("กี่")).toEqual(["ก", "ี", "่"]);
    // To the left of a tall letter
    expect(forms("ปี้")).toEqual(["ป", "f702", "f714"]);
    expect(forms("ป่")).toEqual(["ป", "f705"]);
    // Below a letter that goes down itself, or without the lower part of the letter
    expect(forms("ฎุ")).toEqual(["ฎ", "f718"]);
    expect(forms("ญุ")).toEqual(["f70f", "ุ"]);
    // The font has no form for this one
    expect(forms("ฐุ")).toEqual(["ฐ", "ุ"]);
  });

  it("keeps the text", () => {
    expect(
      shaper
        .shape("ป่า".slice(0, 2))
        .map(({ text }) => text)
        .join(""),
    ).toBe("ป่");
  });
});
