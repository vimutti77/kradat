import {
  ArithmeticEncoder,
  blackRows,
  type Contexts,
  encodeGeneric,
  encodeRefinement,
  jbig2,
  type Jbig2Part,
  type Pixel,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { decodeJbig2 } from "./jbig2";

const { bytes, page, region, segment, u16, u32 } = jbig2;

type Letter = readonly string[];

const CORNER = ["##", "#."];
const LINE = ["#", "#", "#"];
const BOX = ["####", "#..#", "####"];
const CUP = ["#.#", "###"];
const [WIDTH, HEIGHT] = [14, 12];
const PLACE = region(WIDTH, HEIGHT);
/** From which corner of a letter its place is */
const TOP_LEFT = 1 << 4;

const rowsOf = (...segments: readonly number[][]): string[] =>
  blackRows(decodeJbig2([bytes(page(WIDTH, HEIGHT), ...segments)], WIDTH, HEIGHT).pixels, WIDTH);

/** A page with letters at these places */
function pageWith(...letters: ReadonlyArray<readonly [letter: Letter, x: number, y: number]>) {
  return Array.from({ length: HEIGHT }, (_, y) =>
    Array.from({ length: WIDTH }, (__, x) =>
      letters.some(([letter, left, top]) => letter[y - top]?.[x - left] === "#") ? "#" : ".",
    ).join(""),
  );
}

const signed = (pixels: readonly Pixel[]): number[] => pixels.flat().map(value => value & 0xff);

/** What is known about each kind of number or pixel */
class Encoder {
  readonly encoder = new ArithmeticEncoder();

  constructor(readonly known: Record<string, Contexts> = {}) {}

  contexts(kind: string): Contexts {
    return (this.known[kind] ??= new Map());
  }

  number(kind: string, value: number | undefined): void {
    this.encoder.number(this.contexts(kind), value);
  }

  symbol(size: number, value: number): void {
    this.encoder.fixed(this.contexts("symbol"), size, value);
  }

  finish(): Uint8Array {
    return this.encoder.finish();
  }
}

const NEIGHBORS: Pixel[] = [
  [3, -1],
  [-3, -1],
  [2, -2],
  [-2, -2],
];
/** Of the letters that are changed: both look at the usual pixel */
const CHANGED: Pixel[] = [
  [-1, -1],
  [-1, -1],
];

interface DictionarySource {
  refersTo?: number[];
  flags?: number;
  /** Runs of letters that others cannot use, and that they can. All new ones, if there are none */
  runs?: number[];
  known?: Record<string, Contexts>;
}

/** A dictionary with pixels for each letter. Those of the same height have to be next to each other */
function dictionary(
  number: number,
  letters: readonly Letter[],
  { refersTo = [], flags = 0, runs = [0, letters.length], known }: DictionarySource = {},
): number[] {
  const encoder = new Encoder(known);
  let height = 0;
  let width = 0;

  for (const [i, letter] of letters.entries()) {
    if (letter.length !== height) {
      if (i > 0) {
        encoder.number("width", undefined);
      }

      encoder.number("height", letter.length - height);
      height = letter.length;
      width = 0;
    }

    encoder.number("width", letter[0].length - width);
    width = letter[0].length;
    encodeGeneric(encoder.encoder, encoder.contexts("pixels"), letter, {
      template: (flags >> 10) & 3,
      neighbors: NEIGHBORS,
    });
  }

  encoder.number("width", undefined);

  for (const run of runs) {
    encoder.number("export", run);
  }

  const exported = runs.reduce((sum, run, i) => sum + (i % 2 ? run : 0), 0);
  const neighbors = signed(flags >> 10 ? NEIGHBORS.slice(0, 1) : NEIGHBORS);

  return segment(
    number,
    0,
    refersTo,
    [...u16(flags), ...neighbors, ...u32(exported), ...u32(letters.length)],
    encoder.finish(),
  );
}

interface Change {
  old: Letter;
  letter: Letter;
  /** How the number of pixels changes, and where the old letter is besides that */
  numbers: [width: number, height: number, x: number, y: number];
  template: number;
  neighbors?: Pixel[];
}

function change(encoder: Encoder, { old, letter, numbers, template, neighbors }: Change): void {
  const [width, height, x, y] = numbers;

  encodeRefinement(
    encoder.encoder,
    encoder.contexts("changes"),
    letter,
    old,
    [Math.floor(width / 2) + x, Math.floor(height / 2) + y],
    { template, neighbors: neighbors ?? CHANGED },
  );
}

interface Line {
  /** From the line before to this one, and from its start to the start of this one */
  steps: [line: number, first: number];
  /** With the step from the one before, but not for the first one */
  letters: Array<{ symbol: number; step?: number; shift?: number; change?: Change }>;
}

interface TextSource {
  /** How many bits the number of a letter has */
  size: number;
  before?: number;
  lines: Line[];
}

/** Numbers for letters, in the order of 6.4.5 */
function encodeText(
  encoder: Encoder,
  flags: number,
  { size, before = 0, lines }: TextSource,
): void {
  encoder.number("line", before);

  for (const { steps, letters } of lines) {
    encoder.number("line", steps[0]);
    encoder.number("first", steps[1]);

    for (const { symbol, step, shift = 0, change: changed } of letters) {
      if (step !== undefined) {
        encoder.number("step", step);
      }

      if (flags & 12) {
        encoder.number("shift", shift);
      }

      encoder.symbol(size, symbol);

      if (flags & 2) {
        encoder.number("isChanged", changed ? 1 : 0);
      }

      if (changed) {
        for (const [i, value] of changed.numbers.entries()) {
          encoder.number(`change ${i}`, value);
        }

        change(encoder, changed);
      }
    }

    encoder.number("step", undefined);
  }
}

function text(
  number: number,
  refersTo: number[],
  flags: number,
  source: TextSource,
  neighbors: number[] = [],
): number[] {
  const encoder = new Encoder();
  const count = source.lines.reduce((sum, { letters }) => sum + letters.length, 0);

  encodeText(encoder, flags, source);

  return segment(
    number,
    6,
    refersTo,
    [...PLACE, ...u16(flags), ...neighbors, ...u32(count)],
    encoder.finish(),
  );
}

/** The two first letters, in one line */
const TWO: TextSource = {
  size: 1,
  lines: [{ steps: [5, 3], letters: [{ symbol: 0 }, { symbol: 1, step: 2 }] }],
};

describe("Letters in JBIG2 pictures", () => {
  it("have their place at each of their corners, in lines to the right and down", () => {
    const show = (flags: number): string[] =>
      rowsOf(dictionary(1, [CORNER, BOX]), text(2, [1], flags, TWO));
    const [bottomLeft, topLeft, bottomRight, topRight] = [0, 1, 2, 3].map(corner => corner << 4);
    const isTurned = 1 << 6;

    for (const [flags, x, y] of [
      [topLeft, 3, 5],
      [topRight, 3, 5],
    ]) {
      expect(show(flags)).toEqual(pageWith([CORNER, x, y], [BOX, x + 3, y]));
    }

    for (const flags of [bottomLeft, bottomRight]) {
      expect(show(flags)).toEqual(pageWith([CORNER, 3, 4], [BOX, 6, 3]));
    }

    for (const flags of [topLeft, bottomLeft]) {
      expect(show(flags | isTurned)).toEqual(pageWith([CORNER, 5, 3], [BOX, 5, 6]));
    }

    for (const flags of [topRight, bottomRight]) {
      expect(show(flags | isTurned)).toEqual(pageWith([CORNER, 4, 3], [BOX, 2, 6]));
    }
  });

  it("can be on several lines, a little above or below them", () => {
    // Lines have four places across, and letters are three nearer to each other than they say
    const flags = TOP_LEFT | (2 << 2) | (29 << 10);
    const source: TextSource = {
      size: 2,
      before: 1,
      lines: [
        // From 4 above the page to its top
        {
          steps: [1, 1],
          letters: [
            { symbol: 0, shift: 1 },
            { symbol: 2, step: 5, shift: 0 },
          ],
        },
        // The start of a line is told from the one before
        {
          steps: [1, 3],
          letters: [
            { symbol: 1, shift: 3 },
            { symbol: 0, step: 6, shift: 0 },
            { symbol: 0, step: -1, shift: 3 },
          ],
        },
      ],
    };

    expect(rowsOf(dictionary(1, [CORNER, LINE, BOX]), text(2, [1], flags, source))).toEqual(
      pageWith([CORNER, 1, 1], [BOX, 4, 0], [LINE, 4, 7], [CORNER, 7, 4], [CORNER, 4, 7]),
    );
  });

  it("can be drawn in other ways, on black", () => {
    const show = (flags: number): string[] =>
      rowsOf(dictionary(1, [CORNER, BOX]), text(2, [1], TOP_LEFT | flags, TWO));
    const both = pageWith([CORNER, 3, 5], [BOX, 6, 5]);

    // Exclusive or
    expect(show((2 << 7) | (1 << 9))).toEqual(
      both.map(row => row.replace(/./g, pixel => (pixel === "#" ? "." : "#"))),
    );
  });

  it("can be changed where they are drawn", () => {
    const [wide, small] = [["###", "#.#"], ["#"]];

    for (const [template, neighbors] of [
      [0, CHANGED],
      [
        0,
        [
          [-2, 0],
          [2, 1],
        ],
      ],
      [1, []],
    ] as Array<[number, Pixel[]]>) {
      const flags = TOP_LEFT | 2 | (template << 15);
      const parts = { template, neighbors };
      const source: TextSource = {
        size: 1,
        lines: [
          {
            steps: [5, 3],
            letters: [
              { symbol: 0 },
              // One wider, with the old one one to the right
              {
                symbol: 0,
                step: 2,
                change: { old: CORNER, letter: wide, numbers: [1, 0, 1, 0], ...parts },
              },
              {
                symbol: 1,
                step: 2,
                change: { old: BOX, letter: small, numbers: [-3, -2, 0, 1], ...parts },
              },
            ],
          },
        ],
      };

      expect(
        rowsOf(dictionary(1, [CORNER, BOX]), text(2, [1], flags, source, signed(neighbors))),
      ).toEqual(pageWith([CORNER, 3, 5], [wide, 6, 5], [small, 10, 5]));
    }
  });

  it("can be changed to others in another place", () => {
    // Without a pattern, so that each wrong pixel changes what comes after it
    let seed = 7;
    const old = Array.from({ length: 11 }, () =>
      Array.from({ length: 13 }, () => {
        seed = (seed * 75 + 74) % 65537;

        return seed % 5 < 2 ? "#" : ".";
      }).join(""),
    );
    // One less wide and two less high, and moved by two to the right and by three to the top
    const letter = Array.from({ length: 9 }, (_, y) =>
      Array.from({ length: 12 }, (__, x) =>
        x * y === 12 ? "#" : (old[y + 3]?.[x - 2] ?? "."),
      ).join(""),
    );

    for (const [template, neighbors] of [
      [0, CHANGED],
      [
        0,
        [
          [2, -1],
          [-3, 2],
        ],
      ],
      [1, []],
    ] as Array<[number, Pixel[]]>) {
      const numbers = [-1, -2, 3, -2] as Change["numbers"];
      const changed = { old, letter, numbers, template, neighbors };
      const source = {
        size: 0,
        lines: [{ steps: [1, 2], letters: [{ symbol: 0, change: changed }] }],
      } as TextSource;
      const flags = TOP_LEFT | 2 | (template << 15);

      expect(rowsOf(dictionary(1, [old]), text(2, [1], flags, source, signed(neighbors)))).toEqual(
        pageWith([letter, 2, 1]),
      );
    }
  });

  it("can come from several dictionaries, which can give on those of others", () => {
    const source: TextSource = {
      size: 2,
      lines: [
        {
          steps: [2, 1],
          letters: [{ symbol: 0 }, { symbol: 1, step: 2 }, { symbol: 2, step: 2 }],
        },
      ],
    };
    const show = (...parts: Array<readonly [letter: Letter, x: number]>): string[] =>
      pageWith(...parts.map(([letter, x]) => [letter, x, 2] as const));
    const [first, second] = [dictionary(1, [CORNER]), dictionary(2, [LINE, BOX])];

    expect(rowsOf(first, second, text(3, [1, 2], TOP_LEFT, source))).toEqual(
      show([CORNER, 1], [LINE, 4], [BOX, 6]),
    );

    // The last one gives on all but the line, together with its own
    const third = dictionary(3, [CUP], { refersTo: [1, 2], runs: [0, 1, 1, 2] });

    expect(rowsOf(first, second, third, text(4, [3], TOP_LEFT, source))).toEqual(
      show([CORNER, 1], [BOX, 4], [CUP, 9]),
    );
  });

  it("can have pixels with each template, and use what others know about pixels", () => {
    for (const template of [0, 1, 2, 3]) {
      const flags = template << 10;
      const known: Record<string, Contexts> = {};
      const first = dictionary(1, [CORNER, BOX, BOX, BOX], { flags: flags | 0x200, known });
      // Only this is given on, and not what is known about numbers
      const second = dictionary(3, [CORNER, BOX], {
        flags: flags | 0x100,
        refersTo: [1, 2],
        runs: [4, 2],
        known: { pixels: known.pixels },
      });
      const table = segment(2, 53, [], [0, ...u32(0), ...u32(1)], "1 0 0 0");

      const shown = pageWith([CORNER, 3, 5], [BOX, 6, 5]);

      expect(rowsOf(first, table, second, text(4, [3], TOP_LEFT, TWO))).toEqual(shown);

      // Only if it says so
      const other = dictionary(3, [CORNER, BOX], { flags, refersTo: [1, 2], runs: [4, 2] });

      expect(rowsOf(first, table, other, text(4, [3], TOP_LEFT, TWO))).toEqual(shown);
    }
  });

  it("can be made of others", () => {
    const encoder = new Encoder();
    const template = 1;
    const changed = ["#.##", "#..#", "####"];
    const pair = ["##...#", "#....#", ".....#"];

    encoder.number("height", 3);
    // One other letter, which is changed
    encoder.number("width", 4);
    encoder.number("count", 1);
    encoder.symbol(2, 1);
    encoder.number("change 2", 0);
    encoder.number("change 3", 0);
    change(encoder, { old: BOX, letter: changed, numbers: [0, 0, 0, 0], template });
    // Two of them, where one is new
    encoder.number("width", 2);
    encoder.number("count", 2);
    encodeText(encoder, 2, {
      size: 2,
      lines: [
        {
          steps: [0, 0],
          letters: [
            { symbol: 0 },
            {
              symbol: 2,
              step: 4,
              change: { old: changed, letter: LINE, numbers: [-3, 0, 2, 0], template },
            },
          ],
        },
      ],
    });
    encoder.number("width", undefined);
    encoder.number("export", 2);
    encoder.number("export", 2);

    const flags = 2 | (1 << 12);
    const all = segment(
      2,
      0,
      [1],
      [...u16(flags), ...signed(NEIGHBORS), ...u32(2), ...u32(2)],
      encoder.finish(),
    );

    expect(rowsOf(dictionary(1, [CORNER, BOX]), all, text(3, [2], TOP_LEFT, TWO))).toEqual(
      pageWith([changed, 3, 5], [pair, 8, 5]),
    );
  });

  it("are as good as possible if something is damaged", () => {
    const letters = dictionary(1, [CORNER, BOX]);
    const cut: TextSource = {
      size: 1,
      // There is no third letter
      lines: [{ steps: [5, 3], letters: [{ symbol: 0 }] }],
    };
    const good = text(3, [1], TOP_LEFT, cut);

    expect(rowsOf(letters, text(2, [9], TOP_LEFT, TWO), good)).toEqual(pageWith([CORNER, 3, 5]));
    expect(() => rowsOf(letters, text(2, [9], TOP_LEFT, TWO))).toThrow("a letter is missing");
  });

  it("cannot be more than what makes sense", () => {
    const flags = [...u16(0), ...signed(NEIGHBORS)];
    // Four billion letters without pixels, and as many that are drawn
    const many = segment(1, 0, [], flags, u32(0), u32(0xffffffff), [0, 0]);
    // After so many that are the same, the decoder expects the same behind the end of the data
    const letter = { symbol: 0, step: 0 };
    const encoder = new Encoder();

    encodeText(encoder, 0, {
      size: 0,
      lines: [{ steps: [0, 0], letters: Array.from({ length: 200 }, () => letter) }],
    });

    const drawn = segment(2, 6, [1], PLACE, u16(TOP_LEFT), u32(0xffffffff), encoder.finish());

    expect(() => rowsOf(many)).toThrow("too large");
    expect(() => rowsOf(dictionary(1, [[""]]), drawn)).toThrow("too large");
  });
});

describe("Letters in JBIG2 pictures with codes of different lengths", () => {
  // Annex B: tables 4 and 2 for sizes, and 1 for other numbers
  const HEIGHTS = ["", "0", "10", "110"];
  const WIDTHS = ["0", "10", "110", "1110 000"];
  const END = "111111";
  const small = (value: number): string => `0 ${value.toString(2).padStart(4, "0")}`;
  /** Pictures of all letters of a height, next to each other */
  const ROWS = [["###.#", "#.###"], LINE];
  const packed = (rows: Letter): string[] =>
    rows.map(row => row.replaceAll("#", "1").replaceAll(".", "0"));
  /** Table 14, and more of 15 */
  const lettersWith = (
    size: string,
    pixelsOf: (rows: Letter) => Jbig2Part[],
    flags = 1,
  ): number[] =>
    segment(
      1,
      0,
      [],
      [...u16(flags), ...u32(3), ...u32(3)],
      HEIGHTS[2] + WIDTHS[2] + WIDTHS[1] + END + size,
      ...pixelsOf(ROWS[0]),
      HEIGHTS[1] + WIDTHS[1] + END + size,
      ...pixelsOf(ROWS[1]),
      // All of them are for others
      small(0) + small(3),
    );
  const LETTERS = lettersWith(small(0), packed);
  /** Codes for three letters: 0, 10 and 11 */
  const CODES = [...["0000", "0001", "0001"], ...Array.from({ length: 32 }, () => "0000"), "0 1 1"];
  // Tables 11, 6 and 8: from one above the page to 2, then 1, and 2 from one to the next
  const LINE_STEPS = "0  10 1";
  const TEXT = `${LINE_STEPS}  00 0000001  0  11010  10  11010  11  01`;
  const SHOWN = pageWith([CORNER, 1, 2], [CUP, 4, 2], [LINE, 8, 2]);

  it("are pixels as they are", () => {
    const all = segment(2, 6, [1], PLACE, u16(1 | TOP_LEFT), [0, 0], u32(3), CODES.join(""), TEXT);

    expect(rowsOf(LETTERS, all)).toEqual(SHOWN);
  });

  it("can be a little above or below their line", () => {
    const codes = `0 0  00 0000001  10 0  11010  01 10  11010  00 11  01`;
    const flags = 1 | TOP_LEFT | (2 << 2);
    const all = segment(2, 6, [1], PLACE, u16(flags), [0, 0], u32(3), CODES.join(""), codes);

    expect(rowsOf(LETTERS, all)).toEqual(pageWith([CORNER, 1, 2], [CUP, 4, 1], [LINE, 8, 0]));
  });

  it("can have the form of fax machines", () => {
    const [white, black] = [
      ["00110101", "000111", "0111"],
      ["0000110111", "010", "11", "10"],
    ];
    const run = (first: number, second: number): string => `001 ${white[first]} ${black[second]}`;
    const data = [
      bytes(run(0, 3) + run(1, 1) + run(0, 1) + run(1, 3)),
      bytes(run(0, 1) + run(0, 1) + run(0, 1)),
    ];
    const letters = segment(
      1,
      0,
      [],
      [...u16(1), ...u32(3), ...u32(3)],
      HEIGHTS[2] + WIDTHS[2] + WIDTHS[1] + END + small(data[0].length),
      data[0],
      HEIGHTS[1] + WIDTHS[1] + END + small(data[1].length),
      data[1],
      small(0) + small(3),
    );
    const all = segment(2, 6, [1], PLACE, u16(1 | TOP_LEFT), [0, 0], u32(3), CODES.join(""), TEXT);

    expect(rowsOf(letters, all)).toEqual(SHOWN);
  });

  /** A table with the code 0 for some numbers, and 1 for the end */
  const table = (number: number, low: number, size = 0, hasEnd = false): number[] =>
    segment(
      number,
      53,
      [],
      [hasEnd ? 0x21 : 0x20, ...u32(low), ...u32(low + 2 ** size)],
      `1 ${size.toString(2).padStart(3, "0")} 0 0 ${hasEnd ? 1 : ""}`,
    );
  const own = (value: number, size: number): string =>
    size === 0 ? "0" : `0 ${value.toString(2).padStart(size, "0")}`;

  it("can have tables of their own", () => {
    const tables = [
      ...[table(1, 1, 1), table(2, 1, 1, true), table(3, 0, 2), table(4, 5)],
      // For the text: the start of lines, the next letter, and the next line
      ...[table(5, 1), table(6, 2, 0, true), table(7, 0, 2)],
      // How letters change: their size, their place, and how many bytes tell it
      ...[table(8, 1), table(9, 0), table(10, -1), table(11, 0, 1), table(12, 0, 5)],
    ];
    const letters = segment(
      20,
      0,
      [1, 2, 3, 4],
      [...u16(1 | (3 << 2) | (3 << 4) | (3 << 6)), ...u32(3), ...u32(3)],
      own(1, 1) + own(1, 1) + own(0, 1) + "1" + own(0, 2),
      ...packed(ROWS[0]),
      own(0, 1) + own(0, 1) + "1" + own(0, 2),
      ...packed(ROWS[1]),
      small(0) + small(3),
    );
    const wide = ["###", "#.#"];
    const encoder = new Encoder();

    change(encoder, { old: CORNER, letter: wide, numbers: [1, 0, -1, 1], template: 1 });

    const data = encoder.finish();
    const all = segment(
      21,
      6,
      [20, 5, 6, 7, 8, 9, 10, 11, 12],
      PLACE,
      u16(1 | 2 | TOP_LEFT | (1 << 15)),
      u16(0x7fff),
      u32(3),
      CODES.join(""),
      // The first and the last letter do not change
      own(0, 2) +
        own(2, 2) +
        own(0, 0) +
        "10 0" +
        own(0, 0) +
        "0 1" +
        own(0, 0) +
        own(0, 0) +
        own(0, 0) +
        own(1, 1) +
        own(data.length, 5),
      data,
      own(0, 0) + "11 0  1",
    );

    expect(rowsOf(...tables, letters, all)).toEqual(
      pageWith([CUP, 1, 2], [wide, 5, 2], [LINE, 9, 2]),
    );
  });

  it("can have each of the tables that all programs know", () => {
    // The same numbers in the tables that can be chosen (annex B)
    const firsts = ["00 0000001", "1011 00001"];
    const steps = ["11010", "011 1", "11001"];
    const ends = ["01", "00", "10"];
    const lines = ["1100", "110 1", "11100"];
    /** One and minus one, for how letters change */
    const [more, less] = [
      ["110", "101"],
      ["101", "100"],
    ];
    const wide = ["###"];
    const encoder = new Encoder();

    // One wider and one less high, but one further to the left and to the bottom
    change(encoder, { old: CORNER, letter: wide, numbers: [1, -1, -1, 1], template: 1 });

    const data = encoder.finish();
    const show = (first = 0, step = 0, line = 0, sizes = [0, 0, 0, 0]): string[] =>
      rowsOf(
        LETTERS,
        segment(
          2,
          6,
          [1],
          PLACE,
          u16(1 | 2 | TOP_LEFT | (1 << 15)),
          u16(
            first |
              (step << 2) |
              (line << 4) |
              sizes.reduce((bits, table, i) => bits | (table << (6 + i * 2)), 0),
          ),
          u32(2),
          CODES.join(""),
          // From four above the page to its first row
          lines[line] +
            lines[line] +
            firsts[first] +
            "10 0" +
            steps[step] +
            "0 1" +
            more[sizes[0]] +
            less[sizes[1]] +
            less[sizes[2]] +
            more[sizes[3]] +
            small(data.length),
          data,
          ends[step],
        ),
      );
    const shown = pageWith([CUP, 1, 0], [wide, 5, 0]);

    for (const choice of [
      show(),
      show(1),
      ...[show(0, 1), show(0, 2)],
      ...[show(0, 0, 1), show(0, 0, 2)],
      ...[0, 1, 2, 3].map(i =>
        show(
          0,
          0,
          0,
          [0, 1, 2, 3].map(at => (at === i ? 1 : 0)),
        ),
      ),
    ]) {
      expect(choice).toEqual(shown);
    }

    // Tables 5 and 3 for the sizes of letters. Only here, the next ones can be less high
    const letters = segment(
      1,
      0,
      [],
      [...u16(1 | (1 << 2) | (1 << 4)), ...u32(2), ...u32(2)],
      "110" + "10" + "111110" + small(0),
      ...packed(LINE),
      "1111110 11111110" + "110" + "111110" + small(0),
      ...packed(CORNER),
      small(0) + small(2),
    );
    const codes = [...["0000", "0001"], ...Array.from({ length: 33 }, () => "0000"), "0 0"].join(
      "",
    );
    const text = `${LINE_STEPS}  00 0000001  0  11010  1  01`;

    expect(
      rowsOf(letters, segment(2, 6, [1], PLACE, u16(1 | TOP_LEFT), [0, 0], u32(2), codes, text)),
    ).toEqual(pageWith([LINE, 1, 2], [CORNER, 3, 2]));
  });

  it("can be made of others", () => {
    const changed = ["###", "#.#"];
    const encoder = new Encoder();

    change(encoder, { old: CUP, letter: changed, numbers: [0, 0, 0, 0], template: 1 });

    const data = encoder.finish();
    const letters = segment(
      2,
      0,
      [1],
      [...u16(1 | 2 | (1 << 12)), ...u32(2), ...u32(2)],
      // One other letter: its number of three bits, its place, and how many bytes tell the change
      `${HEIGHTS[2]} ${WIDTHS[3]} ${small(1)} 001 0 0 ${small(data.length)}`,
      data,
      // Two others without a change, with tables 11, 6 and 8
      `${WIDTHS[3]} ${small(2)}  0 0  00 0000000  000 0  11010  011 0  01  ${END}` +
        small(3) +
        small(2),
    );
    const codes = [...["0000", "0001"], ...Array.from({ length: 33 }, () => "0000"), "0 0"].join(
      "",
    );
    const all = segment(
      ...([3, 6, [2]] as const),
      PLACE,
      u16(1 | TOP_LEFT),
      [0, 0],
      u32(2),
      codes,
      `${LINE_STEPS}  00 0000001  0  11010  1  01`,
    );

    expect(data.length).toBeLessThan(16);
    expect(rowsOf(LETTERS, letters, all)).toEqual(
      pageWith([changed, 1, 2], [CORNER, 5, 2], [changed, 8, 2]),
    );
  });

  it("are as good as possible if something is damaged", () => {
    const cut = (length: number): number[] =>
      segment(
        ...([2, 6, [1]] as const),
        PLACE,
        u16(1 | TOP_LEFT),
        [0, 0],
        u32(3),
        bytes(CODES.join(""), TEXT).subarray(0, length),
      );

    // The first letter is there
    expect(rowsOf(LETTERS, cut(18 + 2))).toEqual(pageWith([CORNER, 1, 2]));
    expect(() => rowsOf(LETTERS, cut(18))).toThrow("ends too early");

    const flags = 1 | TOP_LEFT;
    const noTable = segment(2, 6, [1], PLACE, u16(flags), u16(3), u32(3), CODES.join(""), TEXT);

    expect(() => rowsOf(LETTERS, noTable)).toThrow("a table is missing");
  });

  it("cannot be more than they say, or have no size", () => {
    const zeros = "0".repeat(32);
    const errorOf = (count: number, ...codes: Jbig2Part[]): string => {
      try {
        // Tables 5 and 3, which can have numbers below 0
        rowsOf(
          segment(
            1,
            0,
            [],
            [...u16(1 | (1 << 2) | (1 << 4)), ...u32(count), ...u32(count)],
            ...codes,
          ),
        );

        return "none";
      } catch (error) {
        return (error as Error).message;
      }
    };

    expect(errorOf(1, "0 10 10")).toMatch("too many letters");
    // A height of -256, and widths of 1 and -256
    expect(errorOf(1, `1111111 ${zeros} 10 111110`, small(0))).toMatch("no size");
    expect(errorOf(2, "0 10 11111110 11111110 111110" + small(0))).toMatch("no size");
    // Runs of letters for others that do not end
    expect(errorOf(1, "0 10 111110" + small(0), [128], small(0).repeat(20))).toBe("none");
  });
});
