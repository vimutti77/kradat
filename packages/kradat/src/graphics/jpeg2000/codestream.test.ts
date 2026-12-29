import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

import { sampleAt } from "../../../fixtures/jpeg2000/picture";
import { PdfError } from "../../syntax/errors";
import { joinBytes } from "./codestream";
import { readPicture } from "./jp2";

const load = (name: string): Uint8Array =>
  Uint8Array.from(readFileSync(`packages/kradat/fixtures/jpeg2000/${name}`));

const u16 = (value: number): number[] => [value >> 8, value & 255];
const u32 = (value: number): number[] => [...u16(value >>> 16), ...u16(value & 0xffff)];

/** Where a marker is behind another place */
const find = (data: Uint8Array, marker: number, from = 0): number =>
  data.findIndex((byte, i) => i >= from && byte === 0xff && data[i + 1] === marker);

/** A marker with its data */
const segment = (marker: number, data: readonly number[]): number[] => [
  ...[0xff, marker],
  ...u16(data.length + 2),
  ...data,
];

/** Change some bytes of a file */
function changed(name: string, marker: number, offset: number, ...bytes: number[]): Uint8Array {
  const file = load(name);

  file.set(bytes, find(file, marker) + offset);

  return file;
}

/** How many numbers are not those of the picture */
function wrongOf(file: Uint8Array): number {
  const { width, planes } = readPicture(file);
  let count = 0;

  for (const [component, { samples }] of planes.entries()) {
    for (const [i, sample] of samples.entries()) {
      count += sample === sampleAt(i % width, Math.floor(i / width), component) ? 0 : 1;
    }
  }

  return count;
}

function codeOf(file: Uint8Array): string | undefined {
  try {
    readPicture(file);
  } catch (error) {
    return error instanceof PdfError ? error.code : String(error);
  }

  return undefined;
}

interface TilePart {
  /** The marker of its start */
  start: Uint8Array;
  /** All its packets, without their headers */
  body: Uint8Array;
  /** The headers of its packets, one after the other */
  headers: Uint8Array;
}

/** Take a file apart that has a marker before each packet, and one behind each header. */
function takeApart(file: Uint8Array): { main: Uint8Array; parts: TilePart[] } {
  const parts: TilePart[] = [];
  let at = find(file, 0x90);
  const main = file.slice(0, at);

  while (file[at + 1] === 0x90) {
    const end =
      at + ((file[at + 6] << 24) | (file[at + 7] << 16) | (file[at + 8] << 8) | file[at + 9]);
    const [headers, bodies]: [Uint8Array[], Uint8Array[]] = [[], []];
    const start = file.slice(at, at + 12);

    at = find(file, 0x93, at) + 2;

    while (at < end) {
      const header = at + 6;
      const body = find(file, 0x92, header) + 2;
      const next = find(file.subarray(0, end), 0x91, body);

      headers.push(file.slice(header, body));
      bodies.push(file.slice(at, header), file.slice(body, next < 0 ? end : next));
      at = next < 0 ? end : next;
    }

    parts.push({ start, headers: joinBytes(headers), body: joinBytes(bodies) });
  }

  return { main, parts };
}

/** The start of a part with a new length, some markers, and its data */
function tilePart({ start, body }: TilePart, markers: readonly number[]): Uint8Array {
  const part = Uint8Array.from([...start, ...markers, 0xff, 0x93, ...body]);

  part.set(u32(part.length), 6);

  return part;
}

/** The data of a marker, without its length */
function dataOf(file: Uint8Array, marker: number): number[] {
  const at = find(file, marker);

  return [...file.subarray(at + 4, at + 2 + file[at + 2] * 256 + file[at + 3])];
}

/** Put markers before another one */
function insert(file: Uint8Array, before: number, ...markers: number[][]): Uint8Array {
  const at = find(file, before);

  return joinBytes([file.subarray(0, at), Uint8Array.from(markers.flat()), file.subarray(at)]);
}

describe("Settings", () => {
  // What is for all components is wrong, but each of them has its own
  it("can be other ones for a component", () => {
    const file = load("inks.j2k");
    const [coding, steps] = [dataOf(file, 0x52), dataOf(file, 0x5c)];
    const wrong = changed("inks.j2k", 0x52, 9, 1);

    wrong[find(wrong, 0x5c) + 5] = 1 << 3;
    expect(wrongOf(wrong)).toBeGreaterThan(5000);

    const own = [0, 1, 2, 3].flatMap(i => [
      segment(0x53, [i, 0, ...coding.slice(5)]),
      segment(0x5d, [i, ...steps]),
    ]);

    expect(wrongOf(insert(wrong, 0x90, ...own))).toBe(0);
    // Those of a component count more than those for all, also in the same tile
    expect(wrongOf(insert(wrong, 0x90, ...own.slice(0, 6)))).toBeGreaterThan(1000);
  });

  it("can be other ones for a tile", () => {
    const file = load("inks.j2k");
    const [coding, steps] = [dataOf(file, 0x52), dataOf(file, 0x5c)];
    const [start, data] = [find(file, 0x90), find(file, 0x93)];
    const part = { start: file.slice(start, start + 12), body: file.slice(data + 2, -2) };
    const main = file.slice(0, start);

    // The number of sizes, for all and for the first component
    main[find(main, 0x52) + 9] = 1;

    const wrong = joinBytes([main, Uint8Array.from(segment(0x53, [0, 0, 1, ...coding.slice(6)]))]);
    const tile = tilePart({ ...part, headers: part.body }, [
      ...segment(0x52, coding),
      ...segment(0x5c, steps),
    ]);

    expect(
      wrongOf(joinBytes([wrong, tilePart({ ...part, headers: part.body }, [])])),
    ).toBeGreaterThan(5000);
    expect(wrongOf(joinBytes([wrong, tile]))).toBe(0);
  });

  it("can have one step for all sizes", () => {
    const file = load("loss-tiles.j2k");
    const steps = find(file, 0x5c);
    const [exponent, mantissa] = [
      file[steps + 5] >> 3,
      ((file[steps + 5] & 7) << 8) | file[steps + 6],
    ];
    const stepOf = (level: number): number[] => u16(((exponent - level) << 11) | mantissa);
    const withSteps = (kind: number, ...bytes: number[]): Uint8Array =>
      joinBytes([
        file.subarray(0, steps),
        Uint8Array.from(segment(0x5c, [(file[steps + 4] & 0xe0) | kind, ...bytes])),
        file.subarray(steps + 2 + file[steps + 2] * 256 + file[steps + 3]),
      ]);
    // Each size is twice as exact as the one before (E.1.1)
    const each = [0, 0, 0, 0, 1, 1, 1].flatMap(stepOf);

    expect(readPicture(withSteps(1, ...stepOf(0))).planes).toEqual(
      readPicture(withSteps(2, ...each)).planes,
    );
  });

  it("can have another number of bits", () => {
    for (const bits of [2, 7, 9, 12, 16]) {
      const { planes } = readPicture(changed("bypass.j2k", 0x51, 40, bits - 1));
      const [plane] = planes;
      const middle = 2 ** (bits - 1);
      const right = Array.from({ length: 45 * 37 }, (_, i) =>
        Math.min(
          Math.max(sampleAt(i % 45, Math.floor(i / 45), 0) - 128 + middle, 0),
          2 * middle - 1,
        ),
      );

      expect(plane.bits).toBe(bits);
      expect([...plane.samples]).toEqual(right);
    }

    // Of 18 bits, only the first 16 are left
    const [plane] = readPicture(changed("deep.j2k", 0x51, 40, 17)).planes;
    const [right] = readPicture(load("deep.j2k")).planes;

    expect(plane.bits).toBe(16);
    expect([...plane.samples]).toEqual(
      [...right.samples].map(value => (value - 2 ** 15 + 2 ** 17) >> 2),
    );
  });
});

describe("Headers of packets", () => {
  const { main, parts } = takeApart(load("tiles-rpcl.j2k"));

  it("can be together in their tile", () => {
    const file = joinBytes([
      main,
      ...parts.map(part => {
        const middle = part.headers.length >> 1;

        // In two parts, and the second one first
        return tilePart(part, [
          ...segment(0x61, [1, ...part.headers.subarray(middle)]),
          ...segment(0x61, [0, ...part.headers.subarray(0, middle)]),
        ]);
      }),
    ]);

    expect(parts.length).toBeGreaterThan(5);
    expect(wrongOf(file)).toBe(0);
  });

  it("can be together for all tiles", () => {
    const all = parts.flatMap(({ headers }) => [...u32(headers.length), ...headers]);
    const file = joinBytes([
      main,
      Uint8Array.from(segment(0x60, [0, ...all.slice(0, 101)])),
      Uint8Array.from(segment(0x60, [1, ...all.slice(101)])),
      ...parts.map(part => tilePart(part, [])),
    ]);

    expect(wrongOf(file)).toBe(0);
  });
});

describe("Orders of packets", () => {
  it("leave out what was already read", () => {
    // The second one begins with the first level again
    const file = load("orders.j2k");
    const second = find(file, 0x5f) + 4 + 7;

    expect(file[second]).toBe(2);
    file[second] = 0;
    expect(wrongOf(file)).toBe(0);
  });

  it("have to be known", () => {
    expect(codeOf(changed("bypass.j2k", 0x52, 5, 9))).toBe("invalid-file");
  });
});

describe("Lengths", () => {
  it("can be left out for the last part of a tile", () => {
    expect(wrongOf(changed("bypass.j2k", 0x90, 6, 0, 0, 0, 0))).toBe(0);
  });

  it("of boxes can be left out, or have more bytes", () => {
    const file = load("styles.jp2");
    const box =
      file.findIndex((_, i) => String.fromCharCode(...file.subarray(i, i + 4)) === "jp2c") - 4;
    const [before, image] = [file.slice(0, box), file.slice(box + 8)];
    const long = [
      ...u32(1),
      ...file.subarray(box + 4, box + 8),
      ...u32(0),
      ...u32(image.length + 16),
    ];
    // If its length is wrong, this one is read as the image
    const next = load("bypass.j2k");

    expect(wrongOf(joinBytes([before, Uint8Array.from(long), image, next]))).toBe(0);
    file.set(u32(0), box);
    expect(wrongOf(file)).toBe(0);
  });
});

describe("Damaged JPEG 2000 images", () => {
  it("show what is there", () => {
    const file = load("tiles-rpcl.j2k");
    const { main, parts } = takeApart(file);
    const [first, ...others] = parts.map(part =>
      tilePart(part, segment(0x61, [0, ...part.headers])),
    );
    const nothing = tilePart({ ...parts[0], body: new Uint8Array() }, []);

    // About half of the tiles are there
    expect(wrongOf(file.subarray(0, file.length >> 1))).toBeLessThan(45 * 37 * 3 * 0.7);
    // The first tile has 12 × 16 pixels
    expect(wrongOf(joinBytes([main, nothing, ...others]))).toBeLessThan(12 * 16 * 3 + 1);
    expect(wrongOf(joinBytes([main, first, ...others, nothing.subarray(0, 8)]))).toBe(0);
    expect(codeOf(joinBytes([main, nothing]))).toBe("invalid-file");
    expect(codeOf(joinBytes([main, nothing.subarray(0, 8)]))).toBe("invalid-file");
    expect(codeOf(main)).toBe("invalid-file");
  });

  it("can have a wrong length at the end of a box", () => {
    const file = load("styles.jp2");

    // The box before the image is so long that it takes the image as well
    file.set(u32(1e6), 12);
    expect(wrongOf(file)).toBe(0);
  });

  const PROBLEMS: Record<
    string,
    Array<[problem: string, marker: number, offset: number, bytes: number[]]>
  > = {
    "invalid-file": [
      ["no size", 0x51, 1, [0x52]],
      ["no width", 0x51, 6, [0, 0, 0, 0]],
      ["no components", 0x51, 38, [0, 0]],
      ["colors for no pixels", 0x51, 41, [0]],
      ["tiles without a size", 0x51, 22, [0, 0, 0, 0]],
      ["a tile that is not there", 0x90, 4, [0, 1]],
      ["no way to know how it is coded", 0x52, 1, [0x64]],
      ["no way to know how exact it is", 0x5c, 1, [0x64]],
      ["steps of a kind that is not known", 0x5c, 4, [0x5f]],
      ["too many sizes", 0x52, 9, [33]],
      ["parts that are too large", 0x52, 10, [9]],
      ["something else than markers", 0x52, 0, [1]],
    ],
    "too-large": [["more pixels than there is memory", 0x51, 6, [0x7f, 0, 0, 0]]],
    unsupported: [
      ["too many components", 0x51, 38, [0x40, 0]],
      ["the coding for a high throughput", 0x52, 12, [0x40]],
    ],
  };

  for (const [code, problems] of Object.entries(PROBLEMS)) {
    for (const [problem, marker, offset, bytes] of problems) {
      it(`with ${problem} are an error`, () => {
        expect(codeOf(changed("bypass.j2k", marker, offset, ...bytes))).toBe(code);
      });
    }
  }

  it("can have as many pixels as the caller allows", () => {
    // 20,000 × 20,000 in gray, in one tile. Only its first part is there, so nothing takes that much memory
    const [side, none] = [u32(20_000), u32(0)];
    const size = [...side, ...side, ...none, ...none, ...side, ...side];
    const large = changed("bypass.j2k", 0x51, 6, ...size).slice(0, 60);
    const read = (maxPixels?: number) => {
      try {
        return readPicture(large, maxPixels).width;
      } catch (error) {
        return String(error);
      }
    };

    expect(read()).toContain("20000 × 20000 pixels. A larger `maxPixels` allows it");
    expect(read(399_999_999)).toContain("allows it");
    expect(read(400_000_000)).toContain("is damaged");
    expect(readPicture(load("bypass.j2k"), 45 * 37).width).toBe(45);
    expect(() => readPicture(load("bypass.j2k"), 45 * 37 - 1)).toThrow("45 × 37 pixels");

    // No PNG file can have so many
    large.set([...u32(60_000), ...u32(60_000)], find(large, 0x51) + 6);
    expect(read(Infinity)).toEndWith("60000 × 60000 pixels");
  });

  it("say if a part of them is missing", () => {
    const problemOf = (file: Uint8Array) => readPicture(file).problem?.message;
    const cut = (name: string, share: number) => {
      const file = load(name);

      return file.subarray(0, Math.floor(file.length * share));
    };

    expect(problemOf(cut("orders.j2k", 0.5))).toBe(
      "A JPEG 2000 image is damaged: it ends too early",
    );
    expect(problemOf(cut("tiles-rpcl.j2k", 0.5))).toBe(
      "A JPEG 2000 image is damaged: some of its tiles are missing",
    );
    // A tile that is there, but does not know how it is coded
    expect(problemOf(joinBytes([load("tiles-rpcl.j2k").subarray(0, -200)]))).toBeDefined();

    // Without only the marker at the end, everything is there
    expect(problemOf(load("orders.j2k").subarray(0, -2))).toBeUndefined();
  });

  it("have nothing missing if they are whole", () => {
    for (const name of readdirSync("packages/kradat/fixtures/jpeg2000")) {
      if (/\.j(?:2k|p2)$/.test(name)) {
        expect([name, readPicture(load(name)).problem]).toEqual([name, undefined]);
      }
    }
  });

  it("with precincts without a size are an error, but not for the smallest image", () => {
    expect(codeOf(changed("precincts-pcrl.j2k", 0x52, 15, 0))).toBe("invalid-file");
    expect(codeOf(changed("precincts-pcrl.j2k", 0x52, 14, 0))).toBeUndefined();
  });

  it("end soon, whatever they say", () => {
    const names = ["styles.jp2", "tiles-rpcl.j2k", "orders.j2k", "layers.j2k", "loss-tiles.j2k"];
    let state = 7;
    const random = (limit: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;

      return (state >>> 8) % limit;
    };

    for (let i = 0; i < 300; i++) {
      const file = load(names[i % names.length]);

      for (let change = 0; change < 4; change++) {
        // Not in the size of the image, because large ones take long
        file[200 + random(file.length - 200)] = random(256);
      }

      expect(["invalid-file", "unsupported", undefined]).toContain(codeOf(file));
    }
  });
});
