import { makeCollection, makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { getStandardFont, loadFont } from "../fonts/font";
import { isPlainSfnt } from "../fonts/sfnt";
import { TrueTypeFont } from "../fonts/truetype";
import { PluginSet, splitByScript } from "./plugins";

const THAI = { script: /\p{Script=Thai}/u };
const LATIN = { script: /\p{Script=Latin}/u };

describe("splitByScript", () => {
  it("gives spaces, digits and signs to the letters before them", () => {
    expect(splitByScript("abc 12 กขค, x", [THAI])).toEqual([
      { text: "abc 12 ", owner: undefined },
      { text: "กขค, ", owner: THAI },
      { text: "x", owner: undefined },
    ]);
  });

  it("gives what comes before the first letter to that letter", () => {
    expect(splitByScript("(12) ก", [THAI])).toEqual([{ text: "(12) ก", owner: THAI }]);
  });

  it("leaves marks with their letters", () => {
    const DEVANAGARI = { script: /\p{Script=Devanagari}/u };

    // The accent is for all writing systems of India, and was cut off from its letter
    expect(splitByScript("क\u0951 a\u0301", [DEVANAGARI])).toEqual([
      { text: "क\u0951 ", owner: DEVANAGARI },
      { text: "a\u0301", owner: undefined },
    ]);
  });

  it("asks the owners in their order", () => {
    expect(splitByScript("aก", [LATIN, THAI]).map(({ owner }) => owner)).toEqual([LATIN, THAI]);
    expect(splitByScript("", [THAI])).toEqual([]);
  });
});

describe("PluginSet", () => {
  const image = {
    canDecode: () => true,
    decode: () => ({ width: 2, height: 2, rgba: new Uint8Array(4) }),
  };

  it("prefers the last plugin", () => {
    const decode = (width: number) => ({
      name: `decoder ${width}`,
      imageDecoder: {
        canDecode: (file: Uint8Array) => file[0] === 1,
        decode: () => ({ width, height: 1, rgba: new Uint8Array(width * 4) }),
      },
    });
    const plugins = new PluginSet([decode(1), decode(2)]);

    expect(plugins.decodeImage(Uint8Array.of(1))?.width).toBe(2);
    expect(plugins.decodeImage(Uint8Array.of(0))).toBeUndefined();
  });

  it("says which plugin made a mistake", () => {
    const plugins = new PluginSet([
      { name: "bad one", findWords: text => [text.toUpperCase()], imageDecoder: image },
    ]);

    expect(() => plugins.wordFinders[0].findWords("abc")).toThrow("bad one");
    expect(() => plugins.decodeImage(new Uint8Array(1))).toThrow("bad one gave 4 bytes");
  });

  it("makes one shaper for each font", () => {
    let count = 0;
    const plugins = new PluginSet([
      {
        name: "shaper",
        createShaper: () => ({ shape: () => [{ glyph: count++, text: "", advance: 0 }] }),
      },
    ]);
    const font = loadFont(makeTrueType([{ name: ".notdef", width: 0 }]));

    expect(plugins.shaperRuns("a", font)[0].owner).toBe(plugins.shaperRuns("b", font)[0].owner);
    // It has no file
    expect(plugins.shaperRuns("a", getStandardFont("Helvetica"))[0].owner).toBeUndefined();
  });

  it("gives shapers the font alone, not the collection that it comes from", () => {
    const files: Uint8Array[] = [];
    const plugins = new PluginSet([
      { name: "shaper", createShaper: file => (files.push(file), { shape: () => [] }) },
    ]);
    const file = makeTrueType([
      { name: ".notdef", width: 0 },
      { name: "A", chars: "A", width: 600 },
    ]);
    const collection = loadFont(makeCollection(file), { face: 1 });

    plugins.shaperRuns("A", loadFont(file));
    plugins.shaperRuns("A", collection);

    expect(files[0]).toBe(file);
    expect(isPlainSfnt(files[1])).toBe(true);
    expect(TrueTypeFont.read(files[1]).glyphOf(0x41)).toBe(1);
  });
});
