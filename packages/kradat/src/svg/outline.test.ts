import { describe, expect, it } from "bun:test";

import { Matrix } from "../graphics/matrix";
import { cornersOf, Outline, outlineOf, outlineOfPath } from "./outline";
import { parseXml } from "./xml";

const CONTEXT = { width: 100, height: 50, fontSize: 16, rootFontSize: 16 };

const shape = (text: string): string | undefined => outlineOf(parseXml(text)!, CONTEXT)?.toString();

const path = (text: string): Outline => outlineOfPath(text)!;

const anglesOf = (text: string): number[] =>
  cornersOf(path(text)).map(({ angle }) => Math.round(angle) || 0);

describe("Outlines", () => {
  it("are those of shapes", () => {
    expect(shape('<rect x="10%" y="10%" width="20" height="30"/>')).toBe("M10 5L30 5L30 35L10 35Z");
    expect(shape('<line x1="1" y2="2"/>')).toBe("M1 0L0 2");
    expect(shape('<polyline points="1 2 3,4 5"/>')).toBe("M1 2L3 4");
    expect(shape('<polygon points="1 2 3 4 5 6"/>')).toBe("M1 2L3 4L5 6Z");
    expect(shape('<path d="M1 2h3v4z"/>')).toBe("M1 2L4 2L4 6Z");
    expect(shape('<circle cx="50%" cy="50%" r="10"/>')).toBe(
      "M60 25C60 30.52285 55.52285 35 50 35C44.47715 35 40 30.52285 40 25" +
        "C40 19.47715 44.47715 15 50 15C55.52285 15 60 19.47715 60 25Z",
    );
    expect(shape('<ellipse rx="-1" ry="5"/>')).toBe(shape('<circle r="5"/>'));
    expect(shape('<circle cx="50" cy="25" r="10"/>')).toBe(
      shape('<ellipse cx="50" cy="25" rx="10"/>'),
    );
  });

  it("can have round corners", () => {
    const round = shape('<rect width="20" height="10" rx="2" ry="3"/>');

    const [kx, ky] = [2 * 0.4477152502, 3 * 0.4477152502].map(
      value => Math.round(value * 1e5) / 1e5,
    );

    expect(round).toBe(
      `M2 0L18 0C${20 - kx} 0 20 ${ky} 20 3L20 7C20 ${10 - ky} ${20 - kx} 10 18 10` +
        `L2 10C${kx} 10 0 ${10 - ky} 0 7L0 3C0 ${ky} ${kx} 0 2 0Z`,
    );
    // One of them is for both, and they are never larger than half of it
    expect(shape('<rect width="20" height="10" ry="3"/>')).toMatch(/^M3 0L17 0C/);
    expect(shape('<rect width="20" height="10" rx="99" ry="-1"/>')).toMatch(/^M10 0L10 0C.* 20 5L/);
    expect(shape('<rect width="20" height="10" rx="0" ry="3"/>')).toBe("M0 0L20 0L20 10L0 10Z");
  });

  it("are not there without a size", () => {
    for (const text of [
      '<rect width="20"/>',
      '<rect width="20" height="-1"/>',
      '<circle r="0"/>',
      '<ellipse rx="-1"/>',
      "<polygon/>",
      "<path/>",
      '<path d="x"/>',
      '<g d="M0 0H1"/>',
    ]) {
      expect(shape(text)).toBeUndefined();
    }
  });

  it("end where the first mistake is", () => {
    expect(path("M0 0H10V10 L 5 x M1 1").toString()).toBe("M0 0L10 0L10 10");
    expect(shape('<polyline points="0 0 5 5 1e10 9 x"/>')).toBe("M0 0L5 5L1000000000 9");
    expect(path("M0 0H5V1e200H7").toString()).toBe("M0 0L5 0");
  });

  it("have a box, also around curves", () => {
    expect(path("M10 20H30V5").box).toEqual({ x: 10, y: 5, width: 20, height: 15 });
    // The handles are outside of it
    expect(path("M0 0C0 40 100 40 100 0").box).toEqual({ x: 0, y: 0, width: 100, height: 30 });
    expect(path("M0 0C40 0 40 100 0 100").box).toEqual({ x: 0, y: 0, width: 30, height: 100 });
    expect(path("M0 0C10 5 20 12 30 30").box).toEqual({ x: 0, y: 0, width: 30, height: 30 });
    // A last move draws nothing
    expect(path("M0 0H10M99 99").box).toEqual({ x: 0, y: 0, width: 10, height: 0 });
    expect(path("M5 5").box).toEqual({ x: 5, y: 5, width: 0, height: 0 });
    expect(new Outline().box).toBeUndefined();
  });

  it("have an area, or are only lines", () => {
    expect(path("M0 0H10V10").hasArea).toBe(true);
    expect(path("M0 0H10M5 5H10M0 0L30 10L15 5L0 0Z").hasArea).toBe(false);
    expect(path("M0 0C5 0 6 0 9 0").hasArea).toBe(false);
    expect(path("M0 0C5 1 6 0 9 0").hasArea).toBe(true);
    // The numbers are not exact here
    expect(path("M0.1 0.1L0.3 0.7L0.2 0.4").hasArea).toBe(false);
  });

  it("have a length, and places on them", () => {
    const line = path("M0 0H30V40");
    const at = line.walk();

    expect(line.length).toBe(70);
    expect(path("M0 0H30V40Z").length).toBe(120);
    expect(at(0)).toEqual({ x: 0, y: 0, angle: 0 });
    expect(at(10)).toEqual({ x: 10, y: 0, angle: 0 });
    expect(at(40)).toEqual({ x: 30, y: 10, angle: 90 });
    expect(at(70)).toEqual({ x: 30, y: 40, angle: 90 });
    expect(at(71)).toBeUndefined();
    expect(at(-1)).toBeUndefined();
    // The gap between two parts takes no way
    expect(path("M0 0H10M50 0H60").walk()(15)).toEqual({ x: 55, y: 0, angle: 0 });

    const circle = outlineOf(parseXml('<circle r="10"/>')!, CONTEXT)!;

    expect(Math.abs(circle.length - 20 * Math.PI)).toBeLessThan(0.05);
  });

  it("can be moved", () => {
    const line = path("M1 2C3 4 5 6 7 8Z");

    expect(line.transform(Matrix.scale(2)).toString()).toBe("M2 4C6 8 10 12 14 16Z");
    expect(line.isUsable).toBe(true);
    expect(line.transform(Matrix.scale(1e14)).isUsable).toBe(false);
  });
});

describe("Corners", () => {
  it("point to the middle between the lines before and after them", () => {
    expect(anglesOf("M0 0H10V10")).toEqual([0, 45, 90]);
    expect(anglesOf("M0 0H10V10H0Z")).toEqual([-45, 45, 135, -135, -45]);
    // Most programs go back to the start before they close it
    expect(anglesOf("M0 0H10V10H0V0Z")).toEqual([-45, 45, 135, -135, -90, -45]);
    // Back and forth
    expect(anglesOf("M0 0H10H0")).toEqual([0, 90, 180]);
    expect(anglesOf("M0 0V10V0")).toEqual([90, 180, -90]);
  });

  it("follow the handles of curves", () => {
    expect(anglesOf("M0 0C0 5 5 10 10 10")).toEqual([90, 0]);
    // A handle at the end says nothing
    expect(anglesOf("M0 0C0 0 5 0 5 5")).toEqual([0, 90]);
    expect(anglesOf("M0 0C0 5 5 5 5 5")).toEqual([90, 0]);
  });

  it("have the direction of what is around them if they have none", () => {
    expect(anglesOf("M0 0H10H10V10")).toEqual([0, 0, 45, 90]);
    expect(anglesOf("M0 0V0H10")).toEqual([0, 0, 0]);
    expect(anglesOf("M5 5")).toEqual([0]);
    // Each part is on its own
    expect(anglesOf("M0 0H10M0 0V10")).toEqual([0, 0, 90, 90]);
  });
});
