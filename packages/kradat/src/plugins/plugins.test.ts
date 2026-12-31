import { makeCollection, makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { getStandardFont, loadFont } from "../fonts/font";
import { isPlainSfnt } from "../fonts/sfnt";
import { TrueTypeFont } from "../fonts/truetype";
import type { Reporter } from "../syntax/errors";
import { PluginSet, pluginsOf, splitByScript } from "./plugins";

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

    expect(plugins.decoderFor(Uint8Array.of(1))?.decode().width).toBe(2);
    expect(plugins.decoderFor(Uint8Array.of(0))).toBeUndefined();
  });

  it("says which plugin made a mistake", () => {
    const plugins = new PluginSet([
      { name: "bad one", findWords: text => [text.toUpperCase()], imageDecoder: image },
    ]);

    expect(() => plugins.wordFinders[0].findWords("abc")).toThrow("bad one");
    expect(() => plugins.decoderFor(new Uint8Array(1))?.decode()).toThrow(
      "bad one returned 4 bytes",
    );
  });

  // Each of these was an error of JavaScript that did not name the plugin, or an image without a size
  it("says so if a plugin gives something else", () => {
    const decoderOf = (made: unknown) =>
      new PluginSet([
        { name: "bad one", imageDecoder: { canDecode: () => true, decode: () => made as never } },
      ]);
    const pixels = { width: 1, height: 1, rgba: new Uint8Array(4) };

    for (const made of [undefined, {}, { ...pixels, rgba: undefined }, { ...pixels, width: 0.5 }]) {
      expect(() => decoderOf(made).decoderFor(new Uint8Array(1))?.decode()).toThrow(
        "bad one returned no image",
      );
    }

    const jpeg = { width: 2, height: 2, jpeg: new Uint8Array(9) };

    expect(decoderOf(jpeg).decoderFor(new Uint8Array(1))?.decode()).toBe(jpeg as never);

    for (const [made, message] of [
      [{ ...jpeg, alpha: new Uint8Array(3) }, "returned 3 bytes for an image of 2 × 2 pixels"],
      [{ ...jpeg, height: 0 }, "returned no image"],
      [{ ...pixels, orientation: 9 }, "from 1 to 8, and the plugin bad one returned 9"],
      [{ ...pixels, colorProfile: 5 }, "returned a colorProfile that is not a Uint8Array"],
    ] as const) {
      expect(() => decoderOf(made).decoderFor(new Uint8Array(1))?.decode()).toThrow(message);
    }

    expect(() =>
      decoderOf(Promise.resolve(pixels)).decoderFor(new Uint8Array(1))?.decode(),
    ).toThrow("The decode() of the plugin bad one cannot be async");

    const others = new PluginSet([
      {
        name: "bad one",
        findWords: (async (text: string) => [text]) as never,
        createShaper: () => ({ shape: () => undefined as never }),
      },
    ]);
    const { shaper } = others.shaperRuns(
      "a",
      loadFont(makeTrueType([{ name: ".notdef", width: 0 }])),
    )[0].owner!;

    expect(() => others.wordFinders[0].findWords("a")).toThrow(
      "bad one has to return a list of words, and cannot be async",
    );
    expect(() => shaper.shape("a", {}, "ltr", { before: "", after: "" })).toThrow(
      "bad one has to return a list of glyphs",
    );
  });

  // The first was an error of JavaScript, and the second one said that it knows every image
  it("says so if a plugin is async where it cannot be", () => {
    const font = loadFont(makeTrueType([{ name: ".notdef", width: 0 }]));

    for (const made of [undefined, Promise.resolve({ shape: () => [] })]) {
      const plugins = new PluginSet([{ name: "bad one", createShaper: () => made as never }]);

      expect(() => plugins.shaperRuns("a", font)).toThrow(
        "The createShaper() of the plugin bad one has to return an object with shape()",
      );
    }

    const decoder = { canDecode: () => Promise.resolve(false) as never, decode: image.decode };

    expect(() =>
      new PluginSet([{ name: "bad one", imageDecoder: decoder }]).decoderFor(new Uint8Array(1)),
    ).toThrow("The canDecode() of the plugin bad one cannot be async");
  });

  // With `g`, a RegExp goes on after what it has found, so the plugin got every other letter
  it("asks for all letters of a script, whatever the flags of its RegExp are", () => {
    for (const flags of ["u", "gu", "yu"]) {
      const [{ script }] = new PluginSet([
        { name: "words", script: new RegExp("[a-z]", flags), findWords: text => [text] },
      ]).wordFinders;

      expect(splitByScript("abcd", [{ script }])).toHaveLength(1);
    }
  });

  it("lets a plugin use what else is in it", () => {
    const plugin = {
      name: "words",
      size: 2,
      findWords(text: string) {
        return [text.slice(0, this.size), text.slice(this.size)];
      },
    };

    expect(new PluginSet([plugin]).wordFinders[0].findWords("abcd")).toEqual(["ab", "cd"]);
  });

  // Nothing was told, until an error said that text in Arabic needs a plugin
  it("tells if somebody has forgotten to wait for a plugin", () => {
    const told: string[] = [];
    const reporter: Reporter = { report: ({ message }) => told.push(message) };
    const plugin = { name: "words" };

    const early = [Promise.resolve(plugin), () => plugin] as never[];

    expect(pluginsOf([...early, plugin], reporter)).toEqual([plugin]);
    expect(pluginsOf(plugin as never, reporter)).toEqual([]);
    expect(told).toEqual([
      "This is not a plugin yet: write await before the function that makes it, as in await harfbuzz()",
      "This is not a plugin yet: call the function that makes it, as in thaiBreak()",
      "The plugins have to be a list, and cannot be of the type object",
    ]);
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
