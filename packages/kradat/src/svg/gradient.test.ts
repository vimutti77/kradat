import { describe, expect, it } from "bun:test";

import { drawn } from "../../fixtures/svg/drawn";

const RED_TO_BLUE = '<stop stop-color="red"/><stop offset="1" stop-color="blue"/>';

/** What fills an area of 100 × 100 */
const filled = (gradient: string): string[] =>
  drawn(`${gradient}<rect width="100" height="100" fill="url(#a)"/>`);

describe("Linear gradients", () => {
  it("go from the left to the right of a shape", () => {
    expect(
      drawn(
        `<linearGradient id="a">${RED_TO_BLUE}</linearGradient>
         <rect x="10" y="20" width="30" height="40" fill="url(#a)"/>`,
      ),
    ).toEqual([
      "[10 20 40 60] W",
      "30 0 0 40 10 20 cm",
      "[0 -1 1 2] W",
      "1 0 0 1 0 0.5 cm",
      "linear: 1 0 0 | 0 0 1",
    ]);
  });

  it("can have places, a direction and a transformation", () => {
    expect(
      filled(
        `<linearGradient id="a" gradientUnits="userSpaceOnUse" x1="50%" y1="0" x2="50" y2="50"
          gradientTransform="translate(5)">${RED_TO_BLUE}</linearGradient>`,
      ).slice(1),
    ).toEqual([
      // Its own direction is down, from 0 to 1, and it goes on around that
      "0 50 -50 0 55 0 cm",
      "[0 -1.9 2 2.1] W",
      "2 0 0 2 0 0.1 cm",
      "linear: 1 0 0 | 0 0 1 | 0 0 1",
    ]);
  });

  it("can be on lines that have no area", () => {
    const line = '<path d="M0 0H9" stroke="url(#a) lime"/>';
    const last = (units: string): string | undefined =>
      drawn(
        `<linearGradient id="a" gradientUnits="${units}">${RED_TO_BLUE}</linearGradient>${line}`,
      ).at(-1);

    // It ends where the group ends
    expect(last("userSpaceOnUse")).toBe(")");
    // One that is as large as the shape needs a size
    expect(last("objectBoundingBox")).toBe("0 0 m 9 0 l S");
  });

  it("can be repeated, also from the other side", () => {
    const repeated = (method: string): string | undefined =>
      filled(
        `<linearGradient id="a" x2=".5" spreadMethod="${method}">${RED_TO_BLUE}</linearGradient>`,
      ).at(-1);

    expect(repeated("repeat")).toBe("linear: 1 0 0 | 0 0 1 || 1 0 0 | 0 0 1");
    expect(repeated("reflect")).toBe("linear: 1 0 0 | 0 0 1 | 1 0 0");
    expect(repeated("wrong")).toBe("linear: 1 0 0 | 0 0 1 | 0 0 1");
  });

  it("take from others what they do not say", () => {
    expect(
      filled(
        `<linearGradient id="a" xlink:href="#b" y2="1"/>
         <linearGradient id="b" href="#c" x2="0" y2="9"/>
         <radialGradient id="c" href="#a">${RED_TO_BLUE}</radialGradient>`,
      ),
    ).toEqual(filled(`<linearGradient id="a" x2="0" y2="1">${RED_TO_BLUE}</linearGradient>`));
  });
});

describe("Radial gradients", () => {
  it("go from the middle to the edges, and have one color around that", () => {
    expect(filled(`<radialGradient id="a">${RED_TO_BLUE}</radialGradient>`).slice(1)).toEqual([
      "50 0 0 50 50 50 cm",
      ...["0 0 1 rg", "[-1 -1 1 1] f"],
      ...["[-1 -1 1 1] W", "1 0 0 1 0 0 cm"],
      "radial: 1 0 0 | 0 0 1",
    ]);
  });

  it("can start somewhere else", () => {
    const last = (attributes: string): string | undefined =>
      filled(`<radialGradient id="a" ${attributes}>${RED_TO_BLUE}</radialGradient>`).at(-1);

    expect(last('fx="75%" fy="25%"')).toBe("radial from 0.5 -0.5: 1 0 0 | 0 0 1");
    // Never outside of the circle, because there would be a cone without colors
    expect(last('fx="200%"')).toBe("radial from 0.99 0: 1 0 0 | 0 0 1");
    // With a first circle of one color
    expect(last('fr="25%"')).toBe("radial: 1 0 0 | 1 0 0 | 0 0 1");
  });

  it("can be repeated until the corners, from wherever they start", () => {
    const repeated = (attributes: string): string[] =>
      filled(
        `<radialGradient id="a" r="25%" spreadMethod="repeat" ${attributes}>${RED_TO_BLUE}</radialGradient>`,
      ).slice(2);
    const colors = (times: number): string => Array(times).fill("1 0 0 | 0 0 1").join(" || ");

    expect(repeated("")).toEqual([...["[-3 -3 3 3] W", "3 0 0 3 0 0 cm", `radial: ${colors(3)}`]]);
    // Circles reach less far on the side where the first color is
    expect(repeated('fx="62.5%"')).toEqual([
      ...["[-7 -5 3 5] W", "5 0 0 5 -2 0 cm", `radial from 0.5 0: ${colors(5)}`],
    ]);
  });

  it("have only the last color without a size", () => {
    expect(filled(`<radialGradient id="a" r="0">${RED_TO_BLUE}</radialGradient>`)).toEqual([
      ...["[0 0 100 100] W", "0 0 1 rg", "[0 0 100 100] f"],
    ]);
    expect(
      drawn(`<radialGradient id="a" r="0"><stop/><stop offset="1" stop-opacity=".5"/></radialGradient>
        <rect width="100" height="100" fill="url(#a)" fill-opacity=".5"/>`)[1],
    ).toBe("opacity 0.25");
  });
});

describe("Colors of gradients", () => {
  const colors = (stops: string): string[] =>
    filled(`<linearGradient id="a" color="lime">${stops}</linearGradient>`);

  it("have places, which never go back", () => {
    expect(
      colors('<stop offset="50%" stop-color="red"/><stop offset=".2" stop-color="blue"/>').at(-1),
    ).toBe("linear: 1 0 0 | 1 0 0 || 0 0 1 | 0 0 1");
  });

  it("are black, or that of the text", () => {
    expect(colors('<stop/><stop offset="1" stop-color="currentColor"/>').at(-1)).toBe(
      "linear: 0 0 0 | 0 1 0",
    );
  });

  it("can be seen through", () => {
    expect(
      colors(
        '<stop stop-color="red" stop-opacity=".5"/><stop offset="1" stop-color="#0000ff80" stop-opacity=".2"/>',
      ).filter(line => /^(?:linear|mask|group|opacity)/.test(line)),
    ).toEqual(["mask (", "linear: 0.5 | 0.1004", "group (", "linear: 1 0 0 | 0 0 1"]);
    // If that is the same for all of them, it needs no mask
    expect(
      colors(
        '<stop stop-color="red" stop-opacity=".5"/><stop offset="1" stop-color="blue" stop-opacity=".5"/>',
      ).slice(0, 3),
    ).toEqual(["[0 0 100 100] W", "opacity 0.5", "group ("]);
  });

  it("can be one, or none", () => {
    expect(colors('<stop stop-color="red" stop-opacity=".5"/>')).toEqual([
      ...["opacity 0.5", "1 0 0 rg", "[0 0 100 100] f"],
    ]);
    expect(colors("")).toEqual([]);
  });
});
