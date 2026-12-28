import { describe, expect, it } from "bun:test";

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
      { name: "bad one", breakLines: text => [text.toUpperCase()], imageDecoder: image },
    ]);

    expect(() => plugins.lineBreakers("abc")[0].owner?.breakLines("abc")).toThrow("bad one");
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
    const font = new Uint8Array(1);

    expect(plugins.shaperRuns("a", font)[0].owner).toBe(plugins.shaperRuns("b", font)[0].owner);
    expect(plugins.shaperRuns("a", undefined)[0].owner).toBeUndefined();
  });
});
