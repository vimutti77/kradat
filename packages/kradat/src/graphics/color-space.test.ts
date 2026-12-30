import { bytesOf, makeProfile } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { type DictEntries, PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import type { PdfValue } from "../syntax/values";
import { readColorSpace } from "./color-space";

const name = (text: string): PdfName => PdfName.of(text);
const dict = (entries: DictEntries): PdfDict => new PdfDict(entries);

/** Red, green and blue as in pictures, from 0 to 255 */
const rgb = (space: PdfValue, color: number[], resources?: PdfDict): number[] =>
  readColorSpace(space, resources)
    .toRgb(color)
    .map(value => Math.round(value * 255));

const profile = (kind: string, N: number, entries: DictEntries = {}): PdfValue[] => [
  name("ICCBased"),
  new PdfStream(dict({ N, ...entries }), Uint8Array.from(makeProfile(kind))),
];

/** A function from no ink to all of it, in the colors of another space */
const inks = (C0: number[], C1: number[]): PdfDict =>
  dict({ FunctionType: 2, Domain: [0, 1], C0, C1, N: 1 });

describe("Color spaces", () => {
  it("are gray, red, green and blue, or inks", () => {
    expect(rgb(name("DeviceGray"), [0.2])).toEqual([51, 51, 51]);
    expect(rgb([name("CalRGB"), dict({})], [1, 0.2, 0])).toEqual([255, 51, 0]);

    // No ink is white. Cyan is a light blue on paper, and all inks together are nearly black
    expect(rgb(name("DeviceCMYK"), [0, 0, 0, 0])).toEqual([255, 255, 255]);
    expect(rgb(name("DeviceCMYK"), [1, 0, 0, 0])).toEqual([0, 174, 239]);
    expect(Math.max(...rgb(name("DeviceCMYK"), [0, 0, 0, 1]))).toBeLessThan(40);
    expect(Math.max(...rgb(name("DeviceCMYK"), [1, 1, 1, 1]))).toBeLessThan(10);
  });

  it("have a name in the resources of the page", () => {
    const resources = dict({ ColorSpace: dict({ CS0: [name("CalGray"), dict({})] }) });

    expect(rgb(name("CS0"), [1], resources)).toEqual([255, 255, 255]);
    expect(() => readColorSpace(name("CS1"), resources)).toThrow("CS1");
  });

  it("have a profile, if it is one for such colors", () => {
    expect(readColorSpace(profile("RGB ", 3), undefined).profile).toHaveLength(128);
    expect(readColorSpace(profile("GRAY", 1), undefined).profile).toHaveLength(128);
    // Viewers refuse pictures with a profile for other colors
    expect(readColorSpace(profile("GRAY", 3), undefined).profile).toBeUndefined();
    expect(readColorSpace(profile("CMYK", 4), undefined).profile).toBeUndefined();
    expect(rgb(profile("CMYK", 4), [0, 0, 0, 0])).toEqual([255, 255, 255]);
    // Without the number of components, there is another space to take
    expect(rgb(profile("RGB ", 0, { Alternate: name("DeviceRGB") }), [0, 1, 0])).toEqual([
      0, 255, 0,
    ]);
  });

  it("tell colors by how people see them", () => {
    const lab = [
      name("Lab"),
      dict({ WhitePoint: [0.9642, 1, 0.8249], Range: [-128, 127, -128, 127] }),
    ];

    expect(rgb(lab, [100, 0, 0])).toEqual([255, 255, 255]);
    expect(rgb(lab, [0, 0, 0])).toEqual([0, 0, 0]);
    // The red of screens, as everybody has it in this space
    expect(rgb(lab, [53.24, 80.09, 67.2])).toEqual([255, 0, 0]);
    expect(readColorSpace(lab, undefined).ranges(8)).toEqual([0, 100, -128, 127, -128, 127]);
    expect(rgb(profile("Lab ", 3), [100, 0, 0])).toEqual([255, 255, 255]);
  });

  it("are a list of colors", () => {
    const list = (table: PdfValue, last = 1) => [name("Indexed"), name("DeviceRGB"), last, table];
    const table = Uint8Array.of(1, 2, 3, 4, 5, 6);

    expect(rgb(list(new PdfString(table)), [1])).toEqual([4, 5, 6]);
    expect(rgb(list(new PdfStream(dict({}), table)), [0])).toEqual([1, 2, 3]);
    // Behind the last one, it is the last one. What the list does not have is 0
    expect(rgb(list(new PdfString(table)), [9])).toEqual([4, 5, 6]);
    expect(rgb(list(new PdfString(table), 255), [9])).toEqual([0, 0, 0]);
  });

  it("are for other inks, with a color for screens", () => {
    const gold = [
      name("Separation"),
      name("Gold"),
      name("DeviceRGB"),
      inks([1, 1, 1], [1, 0.8, 0]),
    ];

    expect(rgb(gold, [0])).toEqual([255, 255, 255]);
    expect(rgb(gold, [1])).toEqual([255, 204, 0]);

    const two = [
      name("DeviceN"),
      [name("Gold"), name("Silver")],
      name("DeviceGray"),
      new PdfStream(
        dict({ FunctionType: 4, Domain: [0, 1, 0, 1], Range: [0, 1] }),
        bytesOf("{ add 2 div 1 exch sub }"),
      ),
    ];

    expect(readColorSpace(two, undefined).components).toBe(2);
    expect(rgb(two, [1, 0.6])).toEqual([51, 51, 51]);
  });

  it("are damaged if they are made of themselves", () => {
    const own: PdfValue[] = [name("Indexed")];

    own.push(own, 1, new PdfString(new Uint8Array(6)));

    expect(() => readColorSpace(own, undefined)).toThrow("does not define the colors");
    expect(() => readColorSpace(undefined, undefined)).toThrow("does not define the colors");
    expect(() => readColorSpace([name("Pattern")], undefined)).toThrow("Pattern");
  });
});
