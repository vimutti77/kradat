import { textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { ContentWriter } from "./content";
import { PathWriter } from "./path";

function draw(use: (path: PathWriter) => void): string[] {
  const out = new ContentWriter();

  use(new PathWriter(out));

  return textOf(out.bytes).trim().split("\n");
}

const svg = (path: string): string[] => draw(writer => writer.svg(path));

describe("Paths", () => {
  it("draw lines, absolute and relative", () => {
    expect(svg("M10 20 L30 20 l0,10 H5 h-5 V0 v7 z")).toEqual([
      "10 20 m",
      "30 20 l",
      "30 30 l",
      "5 30 l",
      "0 30 l",
      "0 0 l",
      "0 7 l",
      "h",
    ]);
  });

  it("go on from the start after closing", () => {
    expect(svg("M10 10 L20 10 Z l5 5").at(-1)).toBe("15 15 l");
  });

  it("take more pairs behind a move as lines", () => {
    expect(svg("m1 1 2 2 3 3")).toEqual(["1 1 m", "3 3 l", "6 6 l"]);
  });

  it("read numbers that nothing separates", () => {
    expect(svg("M.5.5L-1-2 1e1.5")).toEqual(["0.5 0.5 m", "-1 -2 l", "10 0.5 l"]);
  });

  it("draw curves, and go on with them smoothly", () => {
    expect(svg("M0 0 C0 10 10 10 10 0 S20 -10 20 0")).toEqual([
      "0 0 m",
      "0 10 10 10 10 0 c",
      "10 -10 20 -10 20 0 c",
    ]);
    // Without a curve before it, the handle is where it starts
    expect(svg("M5 5 S 10 10 20 5").at(-1)).toBe("5 5 10 10 20 5 c");
    expect(svg("M0 0 Q15 30 30 0 T60 0")).toEqual([
      "0 0 m",
      "10 20 20 20 30 0 c",
      "40 -20 50 -20 60 0 c",
    ]);
  });

  it("draw arcs as curves", () => {
    const quarter = svg("M10 0 A10 10 0 0 1 0 10");

    expect(quarter).toEqual(["10 0 m", "10 5.5228 5.5228 10 0 10 c"]);
    // Flags need no space behind them
    expect(svg("M10 0a10 10 0 01-10 10")).toEqual(quarter);
    // Three quarters the other way
    expect(svg("M10 0 A10 10 0 1 0 0 10")).toHaveLength(4);
    // Too small to reach the other end: it is made larger
    expect(svg("M0 0 A1 1 0 0 1 20 0")[1]).toBe("0 -5.5228 4.4772 -10 10 -10 c");
    // Without a radius, it is a line
    expect(svg("M0 0 A0 5 0 0 1 20 0").at(-1)).toBe("20 0 l");
  });

  it("say where they are wrong", () => {
    expect(() => svg("M0 0 L5")).toThrow("position 7");
    expect(() => svg("L5 5")).toThrow("Not a path");
    expect(() => svg("M0 0 X1")).toThrow("Not a path");
    expect(svg("")).toEqual([""]);
  });

  it("have round corners that are not larger than the rectangle", () => {
    expect(draw(path => path.rectangle(0, 0, 10, 20, 99))[0]).toBe("5 0 m");
    expect(draw(path => path.rectangle(1, 2, 3, 4))).toEqual(["1 2 3 4 re"]);
  });

  it("do not take numbers that are none", () => {
    expect(() => draw(path => path.move(Number.NaN, 0))).toThrow("Not a position");
  });
});
