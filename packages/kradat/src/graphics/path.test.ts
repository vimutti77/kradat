import { textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { ContentWriter } from "./content";
import { PathWriter, readPath } from "./path";

function draw(use: (path: PathWriter) => void, dot?: number): string[] {
  const out = new ContentWriter();

  use(new PathWriter(out, dot));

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

  it("make a dot of a line without a length, which PDF.js leaves out", () => {
    const dots = (path: string): string[] => draw(writer => writer.svg(path).end(), 0.02);

    expect(dots("M20 20z")).toEqual(["20 20 m", "20.02 20 l"]);
    expect(dots("M20 20h0")).toEqual(["20 20 m", "20 20 l", "20.02 20 l"]);
    expect(dots("M20 20C20 20 20 20 20 20")).toContain("20.02 20 l");
    expect(dots("M20 20zM30 30zl5 5")).toEqual([
      ...["20 20 m", "20.02 20 l", "30 30 m", "30.02 30 l"],
      ...["30 30 m", "35 35 l"],
    ]);
    // Not of a move alone, and not of lines that come back
    expect(dots("M20 20M30 30")).toEqual(["20 20 m", "30 30 m"]);
    expect(dots("M20 20h5h-5z")).toEqual(["20 20 m", "25 20 l", "20 20 l", "h"]);
    // Closing twice made a dot at the start
    expect(dots("M20 20h5v5zz")).toEqual(["20 20 m", "25 20 l", "25 25 l", "h"]);
    expect(dots("M20 20C30 30 10 30 20 20")).toHaveLength(2);
    // With flat ends, there is nothing to see
    expect(svg("M20 20z")).toEqual(["20 20 m", "h"]);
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
    expect(() => svg("L5 5")).toThrow("This is not a valid SVG path");
    expect(() => svg("M0 0 X1")).toThrow("This is not a valid SVG path");
    expect(svg("")).toEqual([""]);
  });

  it("are there up to a mistake", () => {
    const steps: string[] = [];
    const add =
      (name: string) =>
      (...numbers: number[]) =>
        steps.push([name, ...numbers].join(" "));
    const out = { move: add("m"), line: add("l"), curve: add("c"), close: add("h") };

    expect(() => readPath("M1 2 l3 4 Z L5", out)).toThrow("This is not a valid SVG path");
    expect(steps).toEqual(["m 1 2", "l 4 6", "h"]);
  });

  it("have round corners that are not larger than the rectangle", () => {
    expect(draw(path => path.rectangle(0, 0, 10, 20, 99))[0]).toBe("5 0 m");
    expect(draw(path => path.rectangle(1, 2, 3, 4))).toEqual(["1 2 3 4 re"]);
  });

  it("know the box around them", () => {
    const boxOf = (use: (path: PathWriter) => void): number[] => {
      const path = new PathWriter(new ContentWriter());

      use(path);

      const { x, y, width, height } = path.box;

      return [x, y, width, height].map(value => Math.round(value * 100) / 100);
    };

    expect(boxOf(path => path.rectangle(1, 2, 30, 40))).toEqual([1, 2, 30, 40]);
    expect(boxOf(path => path.rectangle(1, 2, 30, 40, 5))).toEqual([1, 2, 30, 40]);
    expect(boxOf(path => path.ellipse(50, 60, 20, 10))).toEqual([30, 50, 40, 20]);
    expect(boxOf(path => path.svg("M5 5 L10 0 V20 Z"))).toEqual([5, 0, 5, 20]);
    // Curves do not go as far as their handles
    expect(boxOf(path => path.svg("M0 0 C0 40 20 40 20 0"))).toEqual([0, 0, 20, 30]);
    expect(boxOf(path => path.svg("M0 0 C-30 0 50 10 20 10"))).toEqual([-6.85, 0, 33.71, 10]);
    expect(boxOf(path => path.svg("M10 0 A10 10 0 1 1 0 -10"))).toEqual([-10, -10, 20, 20]);
    // After closing, a curve starts where the outline did
    expect(boxOf(path => path.svg("M0 0 H50 V50 Z c0 -40 20 -40 20 0"))).toEqual([0, -30, 50, 80]);
  });

  it("do not take numbers that are none", () => {
    expect(() => draw(path => path.move(Number.NaN, 0))).toThrow("A position or a size cannot be");
  });
});
