import {
  ArithmeticEncoder,
  blackRows,
  encodeGeneric,
  encodeRefinement,
  jbig2,
  type Pixel,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { decodeJbig2 } from "./jbig2";
import { PixelBudget } from "./jbig2-regions";

const { bytes, page, region, segment, u16, u32 } = jbig2;

/** What a page of the size of the expected rows shows */
function rowsOf(segments: readonly number[][], width: number, height: number): string[] {
  return blackRows(decodeJbig2([bytes(...segments)], width, height).pixels, width);
}

/** What is wrong with a picture that can still be read */
const problemOf = (data: readonly number[], width: number, height: number): string | undefined =>
  decodeJbig2([bytes(data)], width, height).problem?.message;

function codeOf(segments: readonly number[][], size = 8): string {
  try {
    rowsOf(segments, size, size);

    return "none";
  } catch (error) {
    return (error as { code: string }).code;
  }
}

/** Pixels without a pattern, but with rows that are the same as the one above */
function noise(width: number, height: number, seed = 1): string[] {
  const rows: string[] = [];
  let value = seed;

  for (let y = 0; y < height; y++) {
    const row = Array.from({ length: width }, () => {
      value = (value * 75 + 74) % 65537;

      return value % 5 < 2 ? "#" : ".";
    }).join("");

    rows.push(y % 4 === 2 ? rows[y - 1] : row);
  }

  return rows;
}

const USUAL: Pixel[][] = [
  [
    [3, -1],
    [-3, -1],
    [2, -2],
    [-2, -2],
  ],
  [[3, -1]],
  [[2, -1]],
  [[2, -1]],
];
const MOVED: Pixel[][] = [
  [
    [-7, 0],
    [9, -3],
    [-6, -1],
    [0, -12],
  ],
  [[-5, -2]],
  [[8, -1]],
  [[-9, 0]],
];
const signed = (pixels: readonly Pixel[]): number[] => pixels.flat().map(value => value & 0xff);

/** The data of a region with pixels, without its size */
function pixels(rows: readonly string[], template = 0, neighbors = USUAL[template], flags = 0) {
  const encoder = new ArithmeticEncoder();

  encodeGeneric(encoder, new Map(), rows, {
    template,
    neighbors,
    hasSameRows: (flags & 8) !== 0,
  });

  return bytes((template << 1) | flags, signed(neighbors), encoder.finish());
}

const generic = (
  number: number,
  rows: readonly string[],
  [x, y, operator]: number[] = [],
  type = 38,
): number[] =>
  segment(number, type, [], region(rows[0].length, rows.length, x, y, operator), pixels(rows));

const PICTURE = noise(37, 23);
const SMALL = ["##......", "#.#.....", "#.#....."];
/** A picture as fax machines have it, where most is the same as in the row above */
const SMALL_FAX = [
  // No white, two black ones, and then nothing until the end
  "001 00110101 11 1",
  // Black ends one earlier, one white and one black
  "1 010 001 000111 010 1",
  "11111",
].join("");
const FAX_END = "000000000001 000000000001";
const WHITE = ["00110101", "000111", "0111", "1000", "1011", "1100"];
const BLACK = ["0000110111", "010", "11", "10"];

/** The same with a white and a black run after each other, which do not need the row above */
const faxOf = (rows: readonly string[]): string =>
  rows
    .flatMap(row => Array.from(row.matchAll(/(\.+)(#*)|(#+)/g)))
    .map(
      ([, white = "", black = "", only = ""]) =>
        `001 ${WHITE[white.length]} ${BLACK[(black || only).length]}`,
    )
    .join("") + FAX_END;

describe("JBIG2 pictures", () => {
  it("have pixels that depend on those around them", () => {
    for (const template of [0, 1, 2, 3]) {
      for (const neighbors of [USUAL[template], MOVED[template]]) {
        for (const flags of [0, 8]) {
          const data = pixels(PICTURE, template, neighbors, flags);

          expect(rowsOf([page(37, 23), segment(1, 38, [], region(37, 23), data)], 37, 23)).toEqual(
            PICTURE,
          );
        }
      }
    }
  });

  it("have pixels in the form of fax machines", () => {
    for (const end of ["", FAX_END]) {
      const data = [region(8, 3), 1, SMALL_FAX + end];

      expect(rowsOf([page(8, 3), segment(1, 38, [], ...data)], 8, 3)).toEqual(SMALL);
    }
  });

  it("have several parts, which are put on each other", () => {
    const rowsWith = (operator: number): string[] =>
      rowsOf(
        [page(4, 2), generic(1, ["##..", "##.."]), generic(2, ["#.#.", "...."], [0, 0, operator])],
        4,
        2,
      );

    expect(rowsWith(0)).toEqual(["###.", "##.."]);
    expect(rowsWith(1)).toEqual(["#...", "...."]);
    expect(rowsWith(2)).toEqual([".##.", "##.."]);
    expect(rowsWith(3)).toEqual(["#..#", "..##"]);
    expect(rowsWith(4)).toEqual(["#.#.", "...."]);
  });

  it("have parts anywhere, also outside of the page", () => {
    const spot = ["##", "##"];
    const parts = [
      generic(1, spot, [-1, -1]),
      generic(2, spot, [2, 1]),
      generic(3, spot, [4, 3, 4]),
      generic(4, spot, [90, 0]),
    ];

    expect(rowsOf([page(5, 4), ...parts], 5, 4)).toEqual(["#....", "..##.", "..##.", "....#"]);
  });

  it("can be black at first", () => {
    const parts = [page(4, 2, 4), generic(1, [".#"], [1, 0, 4])];

    expect(rowsOf(parts, 4, 2)).toEqual(["#.##", "####"]);
  });

  it("have the size that the PDF file tells", () => {
    expect(rowsOf([page(4, 2), generic(1, ["####", "####"])], 6, 3)).toEqual([
      "####..",
      "####..",
      "......",
    ]);
    expect(rowsOf([page(4, 2), generic(1, ["###.", "####"])], 3, 1)).toEqual(["###"]);
  });

  it("have parts that were written before their size was known", () => {
    const place = [...u32(37), ...u32(1000), ...u32(0), ...u32(0), 0];
    const fax = [...u32(8), ...u32(1000), ...u32(0), ...u32(0), 0];
    const open = (data: number[]): number[] => [
      ...u32(1),
      ...[38, 0, 1],
      ...u32(0xffffffff),
      ...data,
    ];
    const next = generic(2, ["#"], [0, 24]);
    const all = [page(37, 25), open([...place, ...pixels(PICTURE), ...u32(23)]), next];

    expect(rowsOf(all, 37, 25)).toEqual([...PICTURE, ".".repeat(37), "#" + ".".repeat(36)]);

    // Rows behind the last one would be the same as the last one
    const data = bytes(fax, 1, SMALL_FAX + "1".repeat(20), 0, 0, u32(3));

    expect(rowsOf([page(8, 5), open([...data])], 8, 5)).toEqual([
      ...SMALL,
      ...["........", "........"],
    ]);
  });

  it("can be changed by others", () => {
    const old = noise(20, 14, 5);
    const rows = old.map((row, y) => (y % 3 ? row : row.replace("..#", "###")));
    // A large part of both is the same, which can be left out
    const flat = [
      "..........",
      "..........",
      "..........",
      "..####....",
      "..####....",
      "..####....",
    ];
    const flatRows = [...flat.slice(0, 5), "..####..#."];

    for (const [before, after] of [
      [old, rows],
      [flat, flatRows],
    ]) {
      const [width, height] = [before[0].length, before.length];

      for (const template of [0, 1]) {
        for (const neighbors of [
          [
            [-1, -1],
            [-1, -1],
          ],
          [
            [-4, 0],
            [3, 2],
          ],
        ] as Pixel[][]) {
          for (const flags of [0, 2]) {
            const encoder = new ArithmeticEncoder();

            encodeRefinement(encoder, new Map(), after, before, [0, 0], {
              template,
              neighbors,
              hasSameRows: flags === 2,
            });

            const data = [
              ...[template | flags, ...(template ? [] : signed(neighbors))],
              ...encoder.finish(),
            ];
            const parts = [
              page(width, height),
              // The first one is not for the page
              generic(1, before, [], 36),
              segment(2, 42, [1], region(width, height), data),
            ];

            expect(rowsOf(parts, width, height)).toEqual(after);
          }
        }
      }
    }
  });

  it("can change a part of the page", () => {
    const old = noise(12, 9, 7);
    const part = old.slice(2, 7).map(row => row.slice(3, 10));
    const rows = part.map(row => row.replace(".", "#"));
    const encoder = new ArithmeticEncoder();

    encodeRefinement(encoder, new Map(), rows, part, [0, 0], { template: 1, neighbors: [] });

    const change = segment(2, 42, [], region(7, 5, 3, 2, 4), 1, encoder.finish());

    expect(rowsOf([page(12, 9), generic(1, old), change], 12, 9)).toEqual(
      old.map((row, y) => (y < 2 || y > 6 ? row : row.slice(0, 3) + rows[y - 2] + row.slice(10))),
    );
  });
});

describe("Halftones in JBIG2 pictures", () => {
  /** Four patterns of 2 by 2, from white to black */
  const PATTERNS = ["..#.#.##", ".....###"];
  /** The number of a pattern for each place */
  const GRAYS = ["0123", "3210", "1123"];
  const SHOWN = ["..#.#.##", ".....###", "###.#...", "##.#....", "#.#.#.##", ".....###"];

  /** The bits of these numbers in Gray code: the second one is there if it is not the same as the first */
  const planesOf = (skip?: readonly string[]): string[][] =>
    ["23", "12"].map(black =>
      GRAYS.map((row, y) =>
        Array.from(row, (gray, x) =>
          skip?.[y][x] !== "#" && black.includes(gray) ? "#" : ".",
        ).join(""),
      ),
    );

  function patterns(template = 0, isFax = false, count = 4): number[] {
    const neighbors = [[-2, 0], ...USUAL[0].slice(1)].slice(0, USUAL[template].length) as Pixel[];
    const encoder = new ArithmeticEncoder();
    const rows = PATTERNS.map(row => row.slice(0, count * 2));

    encodeGeneric(encoder, new Map(), rows, { template, neighbors });

    const data = isFax ? faxOf(rows) : encoder.finish();

    return segment(1, 16, [], (template << 1) | (isFax ? 1 : 0), 2, 2, u32(count - 1), data);
  }

  /** Patterns with a width of two */
  function encodedPatterns(rows: readonly string[]): Uint8Array {
    const encoder = new ArithmeticEncoder();
    const neighbors = [[-2, 0], ...USUAL[0].slice(1)] as Pixel[];

    encodeGeneric(encoder, new Map(), rows, { template: 0, neighbors });

    return bytes(encoder.finish());
  }

  const grid = (x: number, y: number, stepX: number, stepY: number): number[] => [
    ...[4, 3, x, y].flatMap(value => u32(value)),
    ...u16(stepX),
    ...u16(stepY),
  ];
  const STRAIGHT = grid(0, 0, 512, 0);

  function halftone(template: number, place: number[], flags = 0, skip?: string[]): number[] {
    const neighbors = [[template < 2 ? 3 : 2, -1], ...USUAL[0].slice(1)] as Pixel[];
    const encoder = new ArithmeticEncoder();
    const contexts = new Map();

    for (const plane of planesOf(skip)) {
      encodeGeneric(encoder, contexts, plane, {
        template,
        neighbors: neighbors.slice(0, USUAL[template].length),
        skip,
      });
    }

    const head = [...region(8, 6), (template << 1) | flags, ...place];

    return segment(2, 22, [1], head, encoder.finish());
  }

  it("have small pictures for the shades of gray", () => {
    for (const template of [0, 1, 2, 3]) {
      const parts = [page(8, 6), patterns(template), halftone(template, STRAIGHT)];

      expect(rowsOf(parts, 8, 6)).toEqual(SHOWN);
    }
  });

  it("can have many places", () => {
    const [columns, rows] = [40, 30];
    const planes = [noise(columns, rows, 3), noise(columns, rows, 4)];
    // Two columns are left of the page, and half of the rows are below it
    const place = [columns, rows, -1024, 0].flatMap(value => u32(value));
    const skip = planes[0].map((row, y) =>
      y < rows / 2 ? "##" + ".".repeat(row.length - 2) : "#".repeat(row.length),
    );
    const shown = planes[0].map((row, y) =>
      Array.from(row.slice(2), (first, x) => {
        const isSecond = planes[1][y][x + 2] !== first;

        return first === "#" ? (isSecond ? "##" : "#.") : isSecond ? ".#" : "..";
      }).join(""),
    );

    for (const template of [0, 1, 2, 3]) {
      for (const flags of [0, 8]) {
        const encoder = new ArithmeticEncoder();
        const contexts = new Map();
        const neighbors = [[template < 2 ? 3 : 2, -1], ...USUAL[0].slice(1)] as Pixel[];

        for (const plane of planes) {
          encodeGeneric(
            encoder,
            contexts,
            flags
              ? plane.map((row, y) =>
                  row.replace(/./g, (pixel, x: number) => (skip[y][x] === "#" ? "." : pixel)),
                )
              : plane,
            {
              template,
              neighbors: neighbors.slice(0, USUAL[template].length),
              skip: flags ? skip : undefined,
            },
          );
        }

        // Patterns of two points, in the order of their numbers
        const list = segment(1, 16, [], 0, 2, 1, u32(3), encodedPatterns(["...##.##"]));
        const head = [...region(columns * 2, rows), (template << 1) | flags, ...place];
        const steps = [...u16(512), ...u16(0)];

        // The steps are as large down as to the right, so there is nothing in every second row
        const shownRows = rowsOf(
          [page(columns * 2, rows), list, segment(2, 22, [1], head, steps, encoder.finish())],
          columns * 2,
          rows,
        );

        expect(shownRows.filter((_, y) => y % 2 === 0)).toEqual(
          shown.slice(0, rows / 2).map(row => `${row}....`),
        );
      }
    }
  });

  it("can have the form of fax machines", () => {
    const head = [...region(8, 6), 1, ...STRAIGHT];
    const parts = [
      page(8, 6),
      patterns(0, true),
      segment(2, 22, [1], head, ...planesOf().map(faxOf)),
    ];

    expect(rowsOf(parts, 8, 6)).toEqual(SHOWN);
  });

  it("can have a grid that is turned, and leave out what is outside of the picture", () => {
    // Each step to the right also goes up
    const place = grid(0, 3 * 256, 512, 256);
    const shown = ["......##", "....#.##", "..#..#..", ".....#..", "...#....", ".##.#.#."];

    expect(rowsOf([page(8, 6), patterns(), halftone(0, place)], 8, 6)).toEqual(shown);

    const skip = ["....", "....", "##.#"];

    expect(rowsOf([page(8, 6), patterns(), halftone(0, place, 8, skip)], 8, 6)).toEqual(shown);
  });

  it("can begin with black, and draw in other ways", () => {
    const parts = [page(8, 6), patterns(), halftone(0, STRAIGHT, 0x80 | (2 << 4))];

    expect(rowsOf(parts, 8, 6)).toEqual(
      SHOWN.map(row => row.replace(/./g, pixel => (pixel === "#" ? "." : "#"))),
    );
  });

  it("have the last pattern for numbers without one", () => {
    const parts = [page(8, 6), patterns(0, false, 3), halftone(0, STRAIGHT)];

    expect(rowsOf(parts, 8, 6).slice(0, 2)).toEqual(["..#.#.#.", ".....#.#"]);
  });

  it("need patterns", () => {
    expect(codeOf([page(8, 6), halftone(0, STRAIGHT)])).toBe("invalid-file");
  });
});

describe("Segments of JBIG2 pictures", () => {
  const shared = generic(1, ["#."], [], 36);
  /** Changes nothing, so that it shows the picture that it refers to */
  const copy = (number: number, refersTo: number[]): number[] => {
    const encoder = new ArithmeticEncoder();

    encodeRefinement(encoder, new Map(), ["#."], ["#."], [0, 0], { template: 1, neighbors: [] });

    return segment(number, 42, refersTo, region(2, 1), 1, encoder.finish());
  };

  it("refer to others in several ways", () => {
    // Seven and ten of them, together with the one that is there
    const some = [2, 3, 4, 5, 6, 7];
    const many = [...some, 8, 9, 10];

    for (const parts of [
      copy(2, [1]),
      copy(256, [1]),
      copy(257, [1]),
      copy(70000, [1]),
      copy(300, [...some, 1]),
      copy(300, [...many, 1]),
      // The number of the page has four bytes
      [
        ...copy(2, [1]).slice(0, 4),
        42 | 0x40,
        ...copy(2, [1]).slice(5, 7),
        0,
        0,
        0,
        ...copy(2, [1]).slice(7),
      ],
    ]) {
      expect(rowsOf([page(2, 1), shared, parts], 2, 1)).toEqual(["#."]);
    }
  });

  it("can be in another stream, which several pictures share", () => {
    const streams = [bytes(shared), bytes(page(2, 1), copy(2, [1]))];

    expect(blackRows(decodeJbig2(streams, 2, 1).pixels, 2)).toEqual(["#."]);
  });

  it("can have what files have in front", () => {
    const signature = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a];
    const parts = [page(2, 1), generic(1, ["#."])];

    expect(rowsOf([[...signature, 1, ...u32(1)], ...parts], 2, 1)).toEqual(["#."]);
    // Here the number of pages is not known
    expect(rowsOf([[...signature, 3], ...parts], 2, 1)).toEqual(["#."]);
  });

  it("end with the page, or when the rest makes no sense", () => {
    const parts = [page(2, 2), generic(1, ["#."])];
    const other = generic(3, ["##", "##"]);

    expect(rowsOf([...parts, segment(2, 49, []), other], 2, 2)).toEqual(["#.", ".."]);
    expect(rowsOf([...parts, segment(2, 51, []), other], 2, 2)).toEqual(["#.", ".."]);
    expect(rowsOf([...parts, [13, 10]], 2, 2)).toEqual(["#.", ".."]);
    // An empty page is not a damaged one
    expect(rowsOf([page(2, 1), segment(2, 49, []), [10]], 2, 1)).toEqual([".."]);
  });

  it("can be damaged, but then the others can still be read", () => {
    const good = generic(1, ["#."]);
    const cut = segment(2, 38, [], [0, 0, 0, 1]);

    expect(rowsOf([page(2, 1), cut, good], 2, 1)).toEqual(["#."]);
    expect(problemOf([...page(2, 1), ...cut, ...good], 2, 1)).toContain("ends too early");
    expect(codeOf([page(2, 1), cut])).toBe("invalid-file");
    expect(codeOf([[1, 2, 3]])).toBe("invalid-file");
    expect(codeOf([])).toBe("invalid-file");
  });

  it("tell if the end of them is missing", () => {
    const rows = ["#.#.", ".#.#", "#..#", "##.."];
    const whole = [...page(4, 4), ...generic(1, rows)];

    expect(problemOf(whole, 4, 4)).toBeUndefined();
    // What is behind the end does not matter
    expect(problemOf([...whole, 13, 10, 0, 0], 4, 4)).toBeUndefined();
    expect(problemOf(whole.slice(0, -1), 4, 4)).toContain("ends too early");
    expect(
      problemOf([...page(8, 9), ...segment(1, 38, [], region(8, 9), 1, SMALL_FAX)], 8, 9),
    ).toContain("rows are missing");
    // Even if there is nothing to see in the part that is left
    expect(
      problemOf([...page(4, 4), ...generic(1, ["....", "...."]).slice(0, -1)], 4, 4),
    ).toContain("ends too early");
  });

  it("cannot be larger than what makes sense, or have a template that nobody uses", () => {
    const huge = segment(1, 38, [], region(0xffffffff, 0xffffffff), pixels(["#"]));
    const extended = segment(1, 38, [], region(1, 1), 16, new Array(24).fill(0));

    expect(codeOf([page(8, 8), huge])).toBe("too-large");
    expect(codeOf([page(8, 8), extended])).toBe("unsupported");
  });

  it("can be larger if the caller allows it", () => {
    // A plan of A0 with 600 dpi, with one part for all of it
    const [width, height] = [19_866, 28_087];
    const messageOf = (size: number, isAllowed?: boolean, part = width): string => {
      const budget = new PixelBudget(size, isAllowed);

      try {
        budget.take(part, height);
        budget.take(part, height);

        return "none";
      } catch (error) {
        return (error as Error).message;
      }
    };

    expect(messageOf(width * height, true)).toBe("none");
    expect(messageOf(width * height)).toContain("To allow more, use a larger `maxPixels`");
    // These would not get better with it
    expect(messageOf(64)).not.toContain("maxPixels");
    expect(messageOf(width * height, true, width * 9)).not.toContain("maxPixels");
  });
});
