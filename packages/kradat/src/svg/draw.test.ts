import { makeJpeg } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { contentOf, drawn, newPage, svgOf } from "../../fixtures/svg/drawn";
import { PdfError } from "../syntax/errors";
import { drawSvg } from "./draw-svg";

/** The operators of each line, for lines with `stroke="red"` */
const lineOf = (attributes: string): string[] =>
  drawn(`<path d="M0 0H10V10H0Z" fill="none" stroke="red" ${attributes}/>`);

const codeOf = (inside: string): string | undefined => {
  try {
    drawn(inside);
  } catch (error) {
    return error instanceof PdfError ? error.code : String(error);
  }

  return undefined;
};

describe("Shapes", () => {
  it("are black without a color", () => {
    expect(drawn('<rect x="10" y="20" width="30" height="40"/>')).toEqual([
      ...["0 0 0 rg", "[10 20 40 60] f"],
    ]);
  });

  it("have an area and a line", () => {
    expect(drawn('<path d="M0 0H9V9" fill="red" stroke="#00f" stroke-width="2"/>')).toEqual([
      ...["1 0 0 rg", "0 0 1 RG", "2 w", "4 M", "0 0 m 9 0 l 9 9 l B"],
    ]);
    expect(drawn('<path d="M0 0H9V9H0Z" fill-rule="evenodd"/>').at(-1)).toBe("[0 0 9 9] f*");
    expect(drawn('<path d="M0 0H9V9" fill="none"/>')).toEqual([]);
    expect(lineOf('stroke-width="0"')).toEqual([]);
  });

  it("have a line on top of the area, or below it", () => {
    const steps = (attributes: string): string[] =>
      drawn(`<path d="M0 0H9V9H0Z" fill="red" stroke="blue" ${attributes}/>`).map(
        line => line.split(" ").at(-1) ?? "",
      );

    expect(steps('paint-order="stroke"')).toEqual(["RG", "M", "S", "rg", "f"]);
    expect(steps('paint-order="markers stroke"')).toEqual(["RG", "M", "S", "rg", "f"]);
    expect(steps('paint-order="markers"')).toEqual(["rg", "RG", "M", "B"]);
    expect(steps('paint-order="stroke stroke"')).toEqual(["rg", "RG", "M", "B"]);
    // Where they lie on each other, one can be seen through the other
    expect(steps('stroke-opacity=".5"')).toEqual(["rg", "f", "0.5", "RG", "M", "S"]);
  });

  it("have lines with ends, corners and gaps", () => {
    expect(
      lineOf(
        `stroke-linecap="round" stroke-linejoin="bevel" stroke-miterlimit="7" stroke-dasharray="1,2"
          stroke-dashoffset="-1"`,
      ),
    ).toEqual(["1 0 0 RG", "1 J", "2 j", "7 M", "[1 2] 5 d", "[0 0 10 10] S"]);
    expect(lineOf('stroke-miterlimit="5mm"')).toContain("4 M");
    expect(lineOf('stroke-miterlimit="1e999"')).toContain("1000000000 M");
    // The gaps are as long as the dashes
    expect(lineOf('stroke-dasharray="3"')).toContain("[3] 0 d");
    expect(lineOf('stroke-dasharray="10%"')).toContain("[10] 0 d");
    // As if the line was 4 long
    expect(lineOf('stroke-dasharray="1" pathLength="4"')).toContain("[10] 0 d");

    expect(lineOf('stroke-dasharray="5 .5"')).toContain("[5 0.5] 0 d");
    expect(lineOf('stroke-dasharray="1" pathLength="0"')).toHaveLength(3);

    for (const dashes of ["none", "0", "5 0", "5 -1", "5 x", ""]) {
      expect(lineOf(`stroke-dasharray="${dashes}"`)).toHaveLength(3);
    }
  });

  it("are not filled if they are only lines", () => {
    // Viewers draw a thin line there, which was black under lines that can be seen through
    expect(drawn('<line x2="10" y2="5" stroke="red"/>')).toEqual([
      ...["1 0 0 RG", "4 M", "0 0 m 10 5 l S"],
    ]);
    expect(drawn('<path d="M0 0L10 10"/>')).toEqual([]);
  });

  it("are not drawn if they are hidden, or unknown", () => {
    expect(
      drawn(`<rect width="1" height="1" display="none"/><rect width="1" height="1" visibility="hidden"/>
        <foo><rect width="1" height="1"/></foo><defs><rect width="1" height="1"/></defs>
        <rect width="1" height="1" opacity="0"/>`),
    ).toEqual([]);
    expect(
      drawn(`<g visibility="hidden"><rect width="1" height="1"/>
        <rect width="2" height="2" visibility="visible"/></g>`),
    ).toEqual(["0 0 0 rg", "[0 0 2 2] f"]);
  });

  it("are left out if they are too large for a PDF", () => {
    expect(
      drawn(`<g transform="scale(1e9)"><g transform="scale(1e9)"><rect width="1" height="1"/></g></g>
        <rect width="9e300" height="1" transform="scale(1e9)"/><rect width="2" height="2"/>`).slice(
        -2,
      ),
    ).toEqual(["0 0 0 rg", "[0 0 2 2] f"]);
  });
});

describe("Groups", () => {
  it("move what is in them", () => {
    expect(
      drawn('<g transform="translate(10) scale(2)" fill="red"><rect width="5" height="5"/></g>'),
    ).toEqual(["2 0 0 2 10 0 cm", "1 0 0 rg", "[0 0 5 5] f"]);
    expect(drawn('<g transform="scale(0)"><rect width="5" height="5"/></g>')).toEqual([]);
    // One with a mistake does not count
    expect(drawn('<g transform="scale(2) x"><rect width="5" height="5"/></g>')).toHaveLength(2);
  });

  it("can be turned around a point", () => {
    const turned = (attributes: string): string =>
      drawn(`<rect x="10" y="10" width="10" height="10" ${attributes}/>`)[0];

    expect(turned('transform="rotate(90)" transform-origin="5 5"')).toBe("0 1 -1 0 10 0 cm");
    expect(turned('style="transform: rotate(90deg); transform-box: fill-box"')).toBe(
      "0 1 -1 0 30 0 cm",
    );
    expect(
      turned('style="transform: rotate(90deg); transform-box: fill-box; transform-origin: 0 0"'),
    ).toBe("0 1 -1 0 20 0 cm");
  });

  it("are seen through as a whole", () => {
    expect(
      drawn('<g opacity="50%"><rect width="5" height="5"/><rect width="3" height="3"/></g>'),
    ).toEqual([
      ...["opacity 0.5", "group ("],
      ...["0 0 0 rg", "[0 0 5 5] f", "0 0 0 rg", "[0 0 3 3] f", ")"],
    ]);
  });

  it("can be mixed with what is behind them, but not with the page", () => {
    const inside = '<rect width="5" height="5" style="mix-blend-mode: screen"/>';
    const mixed = ["blend Screen", "isolated (", "0 0 0 rg", "[0 0 5 5] f", ")"];

    expect(drawn(inside)).toEqual(["isolated (", ...mixed, ")"]);
    expect(drawn(`<g style="isolation: isolate">${inside}</g>`)).toEqual([
      ...["isolated (", "isolated (", ...mixed, ")", ")"],
    ]);
  });

  it("know all ways to mix colors by their names in CSS", () => {
    const names = [
      ...["multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn"],
      ...["hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color"],
      ...["luminosity", "Color-Dodge", "normal", "other"],
    ];
    const blends = names.map(name =>
      drawn(`<rect width="5" height="5" style="mix-blend-mode: ${name}"/>`)
        .find(line => line.startsWith("blend "))
        ?.slice(6),
    );

    expect(blends).toEqual([
      ...["Multiply", "Screen", "Overlay", "Darken", "Lighten", "ColorDodge", "ColorBurn"],
      ...["HardLight", "SoftLight", "Difference", "Exclusion", "Hue", "Saturation", "Color"],
      ...["Luminosity", "ColorDodge", undefined, undefined],
    ]);
  });

  it("have one element for each language", () => {
    expect(
      drawn(`<switch><foreignObject/><rect width="1" height="1" systemLanguage="th"/>
        <rect width="2" height="2" systemLanguage="de, en-GB"/><rect width="3" height="3"/></switch>`),
    ).toEqual(["0 0 0 rg", "[0 0 2 2] f"]);
  });
});

describe("Areas in areas", () => {
  it("have units of their own, and cut off what is outside", () => {
    expect(
      drawn(`<svg x="10" y="10" width="20" height="20" viewBox="0 0 10 10">
        <rect width="50%" height="5"/></svg>`),
    ).toEqual(["2 0 0 2 10 10 cm", "[0 0 10 10] W", "0 0 0 rg", "[0 0 5 5] f"]);
    expect(
      drawn('<svg x="10" width="20" height="20"><rect width="50%" height="5"/></svg>'),
    ).toEqual(["1 0 0 1 10 0 cm", "[0 0 20 20] W", "0 0 0 rg", "[0 0 10 5] f"]);
    expect(
      drawn('<svg width="9" height="9" overflow="visible"><rect width="5" height="5"/></svg>'),
    ).toEqual(["0 0 0 rg", "[0 0 5 5] f"]);
  });

  it("can have places and sizes that are parts of the area around them", () => {
    expect(
      drawn(`<svg width="50" height="20" overflow="visible"><svg x="10%" y="10%" width="50%" height="50%">
        <rect width="100%" height="100%"/></svg></svg>`),
    ).toEqual(["1 0 0 1 5 2 cm", "[0 0 25 10] W", "0 0 0 rg", "[0 0 25 10] f"]);
  });

  it("show nothing without a size", () => {
    expect(drawn('<svg width="0"><rect width="5" height="5"/></svg>')).toEqual([]);
    expect(drawn('<svg viewBox="0 0 0 9"><rect width="5" height="5"/></svg>')).toEqual([]);
  });

  it("are also the file itself", () => {
    const page = newPage();

    drawSvg(page, {
      svg: svgOf('<rect width="5" height="5"/>', 'viewBox="10 0 50 100"'),
      x: 0,
      y: 0,
    });
    expect(contentOf(page)).toEqual([
      ...["0.75 0 0 0.75 0 0 cm", "1 0 0 1 15 0 cm", "[-15 0 85 100] W"],
      ...["0 0 0 rg", "[0 0 5 5] f"],
    ]);
  });
});

describe("Copies", () => {
  it("look like the element, with the style of their own place", () => {
    expect(
      drawn(`<defs><g id="a"><rect width="5" height="5"/><rect width="6" height="6" fill="blue"/></g>
        </defs><use href="#a" x="10" fill="red"/>`),
    ).toEqual([...["1 0 0 1 10 0 cm", "1 0 0 rg", "[0 0 5 5] f", "0 0 1 rg", "[0 0 6 6] f"]]);
    expect(drawn('<use xlink:href="#a"/><defs><path id="a" d="M0 0H9V9"/></defs>')).toHaveLength(2);
    expect(drawn('<use href="#b"/><use/><use href="other.svg#b"/>')).toEqual([]);
  });

  it("can be of symbols, as large as they say", () => {
    const symbol = '<symbol id="a" viewBox="0 0 10 10"><rect width="5" height="5"/></symbol>';

    expect(drawn(symbol)).toEqual([]);
    expect(drawn(`${symbol}<use href="#a" x="10" y="10" width="20" height="20"/>`)).toEqual([
      ...["1 0 0 1 10 10 cm", "2 0 0 2 0 0 cm", "[0 0 10 10] W", "0 0 0 rg", "[0 0 5 5] f"],
    ]);
    expect(drawn(`${symbol}<use href="#a"/>`)[0]).toBe("10 0 0 10 0 0 cm");
  });

  // The clip and the mask stayed where they are without x and y
  it("take their clips and masks with them", () => {
    const parts = `<defs><rect id="r" width="8" height="6"/>
      <clipPath id="a"><rect width="4" height="3"/></clipPath>
      <mask id="b" maskUnits="userSpaceOnUse" x="0" y="0" width="8" height="6">
        <rect width="4" height="3" fill="white"/></mask></defs>`;

    expect(drawn(`${parts}<use href="#r" x="20" y="10" clip-path="url(#a)"/>`)).toEqual([
      ...["1 0 0 1 20 10 cm", "[0 0 4 3] W", "0 0 0 rg", "[0 0 8 6] f"],
    ]);
    expect(drawn(`${parts}<use href="#r" x="20" y="10" mask="url(#b)"/>`).slice(0, 3)).toEqual([
      ...["1 0 0 1 20 10 cm", "mask (", "[0 0 8 6] W"],
    ]);
  });

  it("can take the colors from where they are used", () => {
    expect(
      drawn(`<defs><path id="a" d="M0 0H9V9H0Z" fill="context-fill" stroke="context-stroke"/></defs>
        <use href="#a" fill="red" stroke="blue"/>`),
    ).toEqual(["1 0 0 rg", "0 0 1 RG", "4 M", "[0 0 9 9] B"]);
  });

  it("are not in themselves", () => {
    expect(drawn('<g id="a"><use href="#a"/><path d="M0 0H9V9"/></g>')).toHaveLength(4);
    expect(drawn('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>')).toEqual([]);
  });

  it("cannot be billions", () => {
    const line = `<path d="M0 0${"h1".repeat(5000)}"/>`;
    const levels = Array.from(
      { length: 12 },
      (_, i) => `<g id="g${i}">${i ? `<use href="#g${i - 1}"/>`.repeat(10) : line}</g>`,
    );

    expect(codeOf(`<defs>${levels.join("")}</defs><use href="#g11"/>`)).toBe("too-large");
    // Not even where they are only measured
    expect(
      codeOf(`<defs>${levels.join("")}<clipPath id="c" clipPathUnits="objectBoundingBox">
        <rect width="1" height="1"/></clipPath></defs><use href="#g11" clip-path="url(#c)"/>`),
    ).toBe("too-large");
  });
});

describe("Clips", () => {
  const cut = (clips: string, shape = '<rect width="10" height="10" clip-path="url(#a)"/>') =>
    drawn(`<defs>${clips}</defs>${shape}`);
  const square = ["0 0 0 rg", "[0 0 10 10] f"];

  it("cut off what is outside of a shape", () => {
    expect(cut('<clipPath id="a"><rect width="5" height="5"/></clipPath>')).toEqual([
      ...["[0 0 5 5] W", ...square],
    ]);
    expect(
      cut('<clipPath id="a"><rect width="5" height="5" clip-rule="evenodd"/></clipPath>')[0],
    ).toBe("[0 0 5 5] W*");
  });

  it("can have several shapes", () => {
    expect(cut('<clipPath id="a"><path d="M0 0H1V1"/><path d="M5 5H6V6"/></clipPath>')[0]).toBe(
      "0 0 m 1 0 l 1 1 l 5 5 m 6 5 l 6 6 l W",
    );
    // These only touch each other
    expect(cut(`<clipPath id="a"><path d="M0 0H1V1"/><path d="M1 0H2V1"/></clipPath>`)[0]).toBe(
      "0 0 m 1 0 l 1 1 l 1 0 m 2 0 l 2 1 l W",
    );
    // If they lie on each other, one of them could cut a hole into the other
    expect(
      cut(`<clipPath id="a"><rect width="5" height="5" fill="red" opacity=".5"/>
        <rect x="3" width="5" height="5"/></clipPath>`),
    ).toEqual([
      ...["mask (", "1 1 1 rg", "[0 0 5 5] f", "1 1 1 rg", "[3 0 8 5] f", ")"],
      ...["group (", ...square, ")"],
    ]);
  });

  it("can be as large as what they cut", () => {
    const clip = `<clipPath id="a" clipPathUnits="objectBoundingBox">
      <rect width=".5" height="1"/></clipPath>`;

    expect(cut(clip, '<rect x="10" width="20" height="30" clip-path="url(#a)"/>')[0]).toBe(
      "[10 0 20 30] W",
    );
    expect(cut(clip, '<g clip-path="url(#a)"><path d="M0 0H9V9M20 0H30V9"/></g>')[0]).toBe(
      "[0 0 15 9] W",
    );
    const whole = clip.replace('".5"', '"1"');

    expect(
      cut(
        whole,
        `<g clip-path="url(#a)"><path d="M10 20H20V30"/><path d="M30 5H40V10"/>
          <path d="M0 0H99V99" display="none"/></g>`,
      )[0],
    ).toBe("[10 5 40 30] W");
    // Letters go a little below their line
    expect(
      cut(
        whole,
        '<text x="10" y="40" clip-path="url(#a)">ab<tspan x="50" y="60">c</tspan></text>',
      )[0],
    ).toBe("[10 24 58 64.8] W");
    // Something without a size has nothing in it
    expect(cut(clip, '<g clip-path="url(#a)"/>')).toEqual([]);
  });

  // The box had the size that the shapes have in their own units, and a part of them was cut off
  it("are as large as files and symbols in what they cut", () => {
    const clip = `<clipPath id="a" clipPathUnits="objectBoundingBox">
      <rect width="1" height="1"/></clipPath>
      <symbol id="s" viewBox="0 0 10 5"><rect width="10" height="5"/></symbol>`;
    const place = 'x="50" y="40" width="20" height="10"';
    const file = `<svg ${place} viewBox="0 0 10 5"><rect width="10" height="5"/></svg>`;

    expect(cut(clip, `<g clip-path="url(#a)">${file}</g>`)[0]).toBe("[50 40 70 50] W");
    expect(cut(clip, `<g clip-path="url(#a)"><use href="#s" ${place}/></g>`)[0]).toBe(
      "[50 40 70 50] W",
    );
    // The symbol itself is not drawn, but it made the box larger
    expect(
      cut(
        clip,
        `<g clip-path="url(#a)"><symbol id="b"><rect width="99" height="99"/></symbol><use href="#s" ${place}/></g>`,
      )[0],
    ).toBe("[50 40 70 50] W");
    // In the units of the copy, which are moved
    expect(cut(clip, `<use href="#s" ${place} clip-path="url(#a)"/>`).slice(0, 2)).toEqual([
      ...["1 0 0 1 50 40 cm", "[0 0 20 10] W"],
    ]);
  });

  it("can be moved, and cut off themselves", () => {
    expect(
      cut(`<clipPath id="a" transform="scale(2)" clip-path="url(#b)"><rect width="4" height="4"/>
        </clipPath><clipPath id="b"><rect width="5" height="5" transform="translate(1)"/></clipPath>`),
    ).toEqual(["[1 0 6 5] W", "[0 0 8 8] W", ...square]);
  });

  it("can have copies and texts in them", () => {
    expect(
      cut(`<rect id="r" width="5" height="5"/><g id="g"/>
        <clipPath id="a"><use href="#r" x="2"/><use href="#g"/></clipPath>`),
    ).toEqual([
      ...["mask (", "1 0 0 1 2 0 cm", "1 1 1 rg", "[0 0 5 5] f", ")", "group (", ...square, ")"],
    ]);
    expect(cut('<clipPath id="a"><text>a</text></clipPath>')).toContain("(a) Tj");
  });

  it("leave nothing if they are empty, and everything if they are missing", () => {
    expect(cut('<clipPath id="a"/>')).toEqual([]);
    expect(
      cut(`<clipPath id="a" clip-path="url(#b)"><rect width="5" height="5"/></clipPath>
        <clipPath id="b"/>`),
    ).toEqual([]);
    expect(cut('<clipPath id="a"><rect width="5" height="5" display="none"/></clipPath>')).toEqual(
      [],
    );
    expect(cut("")).toEqual(square);
    expect(cut('<g id="a"/>')).toEqual(square);
  });
});

describe("Masks", () => {
  const masked = (mask: string): string[] =>
    drawn(`${mask}<rect x="10" width="20" height="30" mask="url(#a)"/>`);
  const shape = ["group (", "0 0 0 rg", "[10 0 30 30] f", ")"];

  it("show what is under their light parts", () => {
    expect(masked('<mask id="a"><rect width="5" height="5" fill="#808080"/></mask>')).toEqual([
      // A little more than the shape
      ...["mask (", "[8 -3 32 33] W", "0.502 0.502 0.502 rg", "[0 0 5 5] f", ")"],
      ...shape,
    ]);
  });

  it("can count what is not clear, and have other units", () => {
    expect(
      masked(`<mask id="a" mask-type="alpha" maskUnits="userSpaceOnUse" x="1" y="2" width="3" height="4"
        maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="blue"/></mask>`),
    ).toEqual([
      ...["mask (", "[1 2 4 6] W", "20 0 0 30 10 0 cm", "1 1 1 rg", "[0 0 1 1] f", ")"],
      ...shape,
    ]);
  });

  it("have an area around the whole file in its own units", () => {
    expect(
      masked('<mask id="a" maskUnits="userSpaceOnUse"><rect width="5" height="5"/></mask>')[1],
    ).toBe("[-10 -10 110 110] W");
  });

  it("can have a mask", () => {
    const lines =
      masked(`<mask id="a" mask="url(#b)"><rect width="5" height="5" fill="white"/></mask>
      <mask id="b" mask="url(#a)"><rect width="9" height="9" fill="white"/></mask>`);

    expect(lines.filter(line => line === "mask (")).toHaveLength(2);
  });
});

describe("Patterns", () => {
  const filled = (pattern: string, shape = '<path d="M0 0H20V20H0Z" fill="url(#a)"/>'): string[] =>
    drawn(`${pattern}${shape}`);

  it("are repeated", () => {
    expect(
      filled(
        `<pattern id="a" width="10" height="5" patternUnits="userSpaceOnUse">
          <rect width="5" height="5" fill="red"/></pattern>`,
        '<rect x="13" y="20" width="30" height="40" fill="url(#a)"/>',
      ),
    ).toEqual([
      "[13 20 43 60] W",
      // From the corner of the file, and not of the shape: 13 is in the second one
      "tile 10 × 5 at 0.75 0 0 -0.75 7.5 60 (",
      ...["1 0 0 rg", "[0 0 5 5] f", ")", "[13 20 43 60] f"],
    ]);
  });

  it("can be as large as the shape, and have an area of their own", () => {
    expect(
      filled(`<pattern id="a" width=".5" height="50%" viewBox="0 0 2 2" patternTransform="scale(2)">
        <path d="M0 0H1V1"/></pattern>`),
    ).toEqual([
      ...["[0 0 20 20] W", "2 0 0 2 0 0 cm"],
      "tile 10 × 10 at 1.5 0 0 -1.5 0 75 (",
      ...["5 0 0 5 0 0 cm", "0 0 0 rg", "0 0 m 1 0 l 1 1 l f", ")", "[0 0 10 10] f"],
    ]);
    expect(
      filled(`<pattern id="a" width="1" height="1" patternContentUnits="objectBoundingBox">
        <path d="M0 0H1V1"/></pattern>`),
    ).toContain("20 0 0 20 0 0 cm");
    expect(
      filled(
        '<pattern id="a" x=".1" y=".2" width=".5" height=".5"><path d="M0 0H1V1"/></pattern>',
        '<rect width="20" height="10" fill="url(#a)"/>',
      )[1],
    ).toBe("tile 10 × 5 at 0.75 0 0 -0.75 1.5 73.5 (");
  });

  it("take from others what they do not say", () => {
    expect(
      filled(`<pattern id="a" href="#b" width="1"/><pattern id="b" width=".1" height="1" href="#a">
        <path d="M0 0H1V1"/></pattern>`)[1],
    ).toBe("tile 20 × 20 at 0.75 0 0 -0.75 0 75 (");
  });

  it("have another color for shapes that have no size", () => {
    const pattern = '<pattern id="a" width="1" height="1"><path d="M0 0H1V1"/></pattern>';

    expect(filled(pattern, '<path d="M0 0H9" stroke="url(#a) red"/>')[0]).toBe("1 0 0 RG");
    expect(filled(pattern, '<path d="M0 0H9" stroke="url(#a)"/>')).toEqual([]);
    // One with units of its own needs none
    expect(
      filled(
        `<pattern id="a" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 0H1V1"/></pattern>`,
        '<path d="M0 0H9" stroke="url(#a) red"/>',
      ),
    ).toContain("tile 5 × 5 at 1 0 0 1 0 0 (");
    expect(filled("", '<path d="M0 0H9V9" fill="url(#a) red"/>')[0]).toBe("1 0 0 rg");
    expect(filled("", '<path d="M0 0H9V9" fill="url(#a)"/>')).toEqual([]);
  });

  it("fill lines, and nothing if they have no size", () => {
    const lines = filled(
      '<pattern id="a" width="1" height="1"><path d="M0 0H1V1"/></pattern>',
      '<path d="M0 0H9V9H0Z" fill="none" stroke="url(#a)" stroke-width="2"/>',
    );

    expect(lines.slice(0, 6)).toEqual([
      ...["mask (", "1 1 1 RG", "2 w", "4 M", "[0 0 9 9] S", ")"],
    ]);
    // With the corners of the line
    expect(lines).toContain("[-4 -4 13 13] f");
    expect(filled('<pattern id="a" width="1"><path d="M0 0H1V1"/></pattern>')).toEqual([
      "[0 0 20 20] W",
    ]);
    expect(filled('<pattern id="a" width="1" height="1"/>')).toEqual(["[0 0 20 20] W"]);
  });

  it("are not in themselves", () => {
    expect(
      filled(`<pattern id="a" width="1" height="1"><path d="M0 0H1V1" fill="url(#a)"/></pattern>`)
        .length,
    ).toBeLessThan(20);
  });
});

describe("Marks on lines", () => {
  const mark = (attributes: string, inside = '<path d="M0 0H4V4H0Z"/>'): string =>
    `<marker id="m" markerWidth="4" markerHeight="4" refX="2" refY="2" ${attributes}>${inside}</marker>`;
  /** Where the marks are */
  const placesOf = (marker: string, line: string): string[] =>
    drawn(`${marker}<path fill="none" stroke="red" ${line}/>`).filter(text => text.endsWith("cm"));

  it("are at the start, at corners and at the end", () => {
    expect(
      drawn(`${mark("")}<path d="M0 0V10H10" fill="none" stroke="red" marker-mid="url(#m)"/>`),
    ).toEqual([
      ...["1 0 0 RG", "4 M", "0 0 m 0 10 l 10 10 l S"],
      ...["1 0 0 1 -2 8 cm", "[0 0 4 4] W", "0 0 0 rg", "[0 0 4 4] f"],
    ]);
    expect(placesOf(mark(""), 'd="M0 0V10H10" style="marker: url(#m)"')).toEqual([
      ...["1 0 0 1 -2 -2 cm", "1 0 0 1 -2 8 cm", "1 0 0 1 8 8 cm"],
    ]);
  });

  it("are turned with the line, and as large as it is wide", () => {
    expect(
      placesOf(
        mark('orient="auto"'),
        'd="M0 0V10" stroke-width="2" marker-start="url(#m)" marker-end="url(#m)"',
      ),
    ).toEqual(["0 2 -2 0 4 -4 cm", "0 2 -2 0 4 6 cm"]);
    expect(
      placesOf(
        mark('orient="auto-start-reverse" markerUnits="userSpaceOnUse"'),
        'd="M0 0V10" stroke-width="2" marker-start="url(#m)" marker-end="url(#m)"',
      ),
    ).toEqual(["0 -1 1 0 -2 2 cm", "0 1 -1 0 2 8 cm"]);
    expect(placesOf(mark('orient="90"'), 'd="M0 0H10" marker-end="url(#m)"')).toEqual([
      "0 1 -1 0 12 -2 cm",
    ]);
  });

  it("can have an area of their own", () => {
    expect(
      placesOf(
        mark('viewBox="0 0 8 8"').replace('refX="2" refY="2"', 'refX="center" refY="bottom"'),
        'd="M0 0H10" marker-end="url(#m)"',
      ),
    ).toEqual(["0.5 0 0 0.5 8 -4 cm"]);
    expect(placesOf(mark('viewBox="0 0 0 8"'), 'd="M0 0H10" marker-end="url(#m)"')).toEqual([]);
    expect(
      placesOf(
        mark('viewBox="2 2 8 8"').replace('refX="2" refY="2"', 'refX="center" refY="center"'),
        'd="M0 0H10" marker-end="url(#m)"',
      ),
    ).toEqual(["0.5 0 0 0.5 7 -3 cm"]);
    // Without a point, that is the corner
    expect(
      placesOf(mark("").replace('refX="2" refY="2"', ""), 'd="M0 0H10" marker-end="url(#m)"'),
    ).toEqual(["1 0 0 1 10 0 cm"]);
  });

  it("can have the color of the line", () => {
    expect(
      drawn(`${mark("", '<path d="M0 0H4V4" fill="context-stroke"/>')}
        <path d="M0 0H9" stroke="blue" marker-end="url(#m)"/>`),
    ).toContain("0 0 1 rg");
  });

  it("are not on other shapes", () => {
    expect(drawn(`${mark("")}<rect width="9" height="9" marker-start="url(#m)"/>`)).toHaveLength(2);
  });
});

// All of this is as Chrome draws it
describe("Backgrounds", () => {
  const filled = (style: string, inside = ""): string[] => {
    const page = newPage();

    drawSvg(page, { svg: svgOf(inside, `style="${style}"`), x: 0, y: 0 });

    return contentOf(page).slice(1);
  };
  const RED = ["1 0 0 rg", "[0 0 100 100] f"];
  const AREA = "[0 0 100 100] W";

  it("are below everything else", () => {
    expect(filled("background: #f00", '<rect width="9" height="9"/>')).toEqual([
      ...[...RED, AREA, "0 0 0 rg", "[0 0 9 9] f"],
    ]);

    for (const style of [
      "background-color: red",
      "background: no-repeat red",
      "--a: red none; background: var(--a)",
      "color: red; background: currentColor",
      "background: light-dark(red, blue)",
      "background: none; background-color: red",
    ]) {
      expect(filled(style)).toEqual([...RED, AREA]);
    }

    for (const style of ["background: none", "background-color: red; background: none"]) {
      expect(filled(style)).toEqual([AREA]);
    }

    // On a page with a color, a white one can be seen
    expect(filled("background: white")).toEqual(["1 1 1 rg", RED[1], AREA]);
    expect(filled("background: rgba(255, 0, 0, 0.5)")).toContain("opacity 0.5");
  });

  it("are the same if nothing else can be seen", () => {
    expect(filled("background: red; display: none")).toEqual(RED);
    expect(filled("background: red; opacity: 0; transform: rotate(45deg)")).toEqual(RED);
  });

  // In the group, there was only the color of the background below, and not the paper: the shape had another color
  it("do not blend with what is on them", () => {
    const lines = filled(
      "background: #9cf",
      '<rect width="9" height="9" fill="#fc0" style="mix-blend-mode: multiply"/>',
    );

    expect(lines.indexOf(RED[1])).toBeGreaterThan(-1);
    expect(lines.indexOf(RED[1])).toBeLessThan(lines.findIndex(line => line.includes("(")));
  });

  it("stay as they are if a later one has a mistake", () => {
    for (const style of [
      ...["background: red; background: foo", "background: red; background: red blue"],
      ...["background: red; background-color: foo", "background-color: red; background: 1px foo"],
    ]) {
      expect([style, filled(style)]).toEqual([style, [...RED, AREA]]);
    }
  });

  it("are only for the file itself", () => {
    expect(
      drawn('<svg width="9" height="9" style="background: red"/><g style="background: red"/>'),
    ).toEqual(["[0 0 9 9] W"]);
  });
});

// All of this is as Chrome draws it
describe("Lines that keep their width", () => {
  const KEEP = 'vector-effect="non-scaling-stroke"';
  const scaled = (inside: string, attributes = "", options = {}): string[] => {
    const page = newPage();

    drawSvg(page, { svg: svgOf(inside, `viewBox="0 0 10 10" ${attributes}`), x: 0, y: 0 }, options);

    return contentOf(page).slice(3);
  };
  const line = (attributes = KEEP): string =>
    `<path d="M0 5H10V6" fill="none" stroke="#000" stroke-width="4" ${attributes}/>`;

  it("have it in pixels of the page", () => {
    expect(scaled(line(""))).toEqual(["0 0 0 RG", "4 w", "4 M", "0 5 m 10 5 l 10 6 l S"]);
    expect(scaled(line())).toEqual([
      ...["0.1 0 0 0.1 0 0 cm", "0 0 0 RG", "4 w", "4 M", "0 50 m 100 50 l 100 60 l S"],
    ]);
    expect(scaled(line('style="vector-effect: non-scaling-stroke"'))).toEqual(scaled(line()));
    // Four times as large, with the same line
    expect(scaled(line(), "", { width: 300 })).toEqual([
      ...["0.025 0 0 0.025 0 0 cm", "0 0 0 RG", "4 w", "4 M", "0 200 m 400 200 l 400 240 l S"],
    ]);
    // It belongs to the shape, and not to those in a group
    expect(scaled(`<g ${KEEP}>${line("")}</g>`)).toEqual(scaled(line("")));
  });

  it("are as wide in both directions if the drawing is stretched", () => {
    const [matrix, , width, , path] = scaled(line(), 'preserveAspectRatio="none"', {
      ...{ width: 225, height: 75, fit: "stretch" },
    });

    expect([matrix, width, path]).toEqual([
      ...["0.03333333 0 0 0.1 0 0 cm", "4 w", "0 50 m 300 50 l 300 60 l S"],
    ]);
  });

  it("have dashes in the same pixels", () => {
    expect(scaled(line(`${KEEP} stroke-dasharray="10 5"`))).toContain("[10 5] 0 d");
    // All browsers take the length without the scale, which is 11 here
    expect(scaled(line(`${KEEP} stroke-dasharray="10 5" pathLength="22"`))).toContain(
      "[5 2.5] 0 d",
    );
  });

  // All browsers take the place that a mask has in the file. In that of the shape, less of it could be seen
  it("do not have the scale of a mask, a pattern or a marker around them", () => {
    const widths = (inside: string): string[] => {
      const lines = scaled(inside);
      const at = lines.findIndex(text => text.endsWith(" l S"));

      return [lines.slice(0, at).findLast(text => text.endsWith(" cm")) ?? "", lines[at]];
    };
    const mask = (group: string): string =>
      `${group}<mask id="k" maskContentUnits="objectBoundingBox">${line().replaceAll("#000", "#fff")}</mask>
        ${group && "</g>"}<rect width="5" height="5" mask="url(#k)"/>`;

    expect(widths(mask(""))).toEqual(["0.1 0 0 0.1 0 0 cm", "0 50 m 100 50 l 100 60 l S"]);
    expect(widths(mask('<g transform="scale(2)">'))).toEqual([
      ...["0.05 0 0 0.05 0 0 cm", "0 100 m 200 100 l 200 120 l S"],
    ]);
    expect(
      widths(`<pattern id="p" width="1" height="1" viewBox="0 0 50 50">${line()}</pattern>
        <rect width="10" height="10" fill="url(#p)"/>`),
    ).toEqual(["0.1 0 0 0.1 0 0 cm", "0 50 m 100 50 l 100 60 l S"]);
  });

  it("can have a gradient", () => {
    const lines = scaled(`<linearGradient id="g"><stop stop-color="red"/><stop offset="1"/>
      </linearGradient><path d="M0 5H10V6" fill="none" stroke="url(#g)" ${KEEP}/>`);

    expect(lines.slice(0, 6)).toEqual([
      ...["mask (", "0.1 0 0 0.1 0 0 cm", "1 1 1 RG", "4 M", "0 50 m 100 50 l 100 60 l S", ")"],
    ]);
  });

  it("can be around letters", () => {
    expect(
      scaled(`<text y="9" fill="none" stroke="#000" stroke-width="2" ${KEEP}>I</text>`),
    ).toContain("0.2 w");
  });

  it("have markers of the same size", () => {
    expect(
      scaled(`<marker id="m" markerWidth="4" markerHeight="4"><path d="M0 0H4V4"/></marker>
        ${line(`${KEEP} marker-start="url(#m)"`)}`),
    ).toContain("0.4 0 0 0.4 0 5 cm");
  });

  it("are scaled with a picture that they are in", () => {
    const file = `<svg width="100" height="100" viewBox="0 0 10 10">${line()}</svg>`;

    // In the picture, a unit is a pixel, and each of them is ten on the page
    expect(
      scaled(
        `<image width="10" height="10" href="data:image/svg+xml,${encodeURIComponent(file)}"/>`,
      ).slice(-4),
    ).toEqual(["0 0 0 RG", "4 w", "4 M", "0 5 m 10 5 l 10 6 l S"]);
  });
});

describe("Pictures", () => {
  const photo = btoa(String.fromCharCode(...makeJpeg({ width: 20, height: 10, components: 3 })));
  const image = (attributes: string, data = `data:image/jpeg;base64,${photo}`): string[] =>
    drawn(`<image ${attributes} href="${data}"/>`);

  it("are as large as the file says, or as they are", () => {
    expect(image('x="5" width="10" height="10"')).toEqual([
      ...["0.5 0 0 0.5 5 2.5 cm", "[0 -5 20 15] W", "20 0 0 -10 0 10 cm", "image 20 × 10"],
    ]);
    expect(image("")).toEqual(["[0 0 20 10] W", "20 0 0 -10 0 10 cm", "image 20 × 10"]);
    expect(image('width="40"')[0]).toBe("2 0 0 2 0 0 cm");
    expect(image('height="5"')[0]).toBe("0.5 0 0 0.5 0 0 cm");
    expect(image('height="0"')).toEqual([]);
    expect(
      image('width="10" height="10" style="transform-box: fill-box; transform: rotate(90deg)"')[0],
    ).toBe("0 1 -1 0 10 0 cm");
  });

  it("can be SVG files", () => {
    const file = "<svg width='20' height='10'><rect width='5' height='5'/></svg>";
    const lines = ["[0 0 20 10] W", "[0 0 20 10] W", "0 0 0 rg", "[0 0 5 5] f"];

    expect(image("", `data:image/svg+xml,${encodeURIComponent(file)}`)).toEqual(lines);
    expect(image("", `data:image/svg+xml;utf8;base64,${btoa(file)}`)).toEqual(lines);
  });

  // As in Chrome and in Firefox
  it("can be SVG files with other sides than their place", () => {
    const file = (attributes: string): string =>
      `data:image/svg+xml,${encodeURIComponent(`<svg ${attributes}><rect width='5' height='5'/></svg>`)}`;
    const placed = (attributes: string): string[] =>
      image('width="40" height="10"', file(attributes));
    const shape = ["0 0 0 rg", "[0 0 5 5] f"];

    // The background was only where the rest of the file is
    expect(
      placed("width='20' height='20' viewBox='0 0 20 20' style='background: red'").slice(0, 4),
    ).toEqual(["[0 0 40 10] W", "1 0 0 rg", "[0 0 40 10] f", "0.5 0 0 0.5 15 0 cm"]);
    // Without a viewBox, it is stretched
    expect(placed("width='20' height='20'")).toEqual([
      ...["[0 0 40 10] W", "2 0 0 0.5 0 0 cm", "[0 0 20 20] W", ...shape],
    ]);
    // Without a size, it was as large as one on a page, and so much too small here
    expect(placed("")).toEqual(["[0 0 40 10] W", "[0 0 40 10] W", ...shape]);
    // Only the side that the file has is stretched. The other one was that of a file on a page
    expect(placed("width='20'")[1]).toBe("2 0 0 1 0 0 cm");
    expect(placed("height='20'")[1]).toBe("1 0 0 0.5 0 0 cm");
    expect(placed("width='50%'")[1]).toBe("2 0 0 1 0 0 cm");
    // Styles do not count for an image
    expect(placed("style='width: 20px; height: 20px'")).toEqual(placed(""));
    // The size of the file has no say if it has a viewBox
    expect(placed("width='20' height='40' viewBox='0 0 20 20'")).toEqual(
      placed("viewBox='0 0 20 20'"),
    );
  });

  // Measured in Chrome, Firefox and WebKit
  it("can be SVG files that do not say how large they are", () => {
    const areaOf = (place: string, attributes: string): string =>
      image(
        place,
        `data:image/svg+xml,${encodeURIComponent(`<svg ${attributes}><path d='M0 0h9v9z'/></svg>`)}`,
      )[0];

    for (const [attributes, ...areas] of [
      ["", "300 150", "60 150", "300 60"],
      ["width='100'", "100 150", "60 150", "100 60"],
      ["height='50'", "300 50", "60 50", "300 60"],
      ["width='100' height='50'", "100 50", "60 30", "120 60"],
      ["viewBox='0 0 50 50'", "150 150", "60 60", "60 60"],
      ["viewBox='0 0 200 50'", "300 75", "60 15", "240 60"],
      ["viewBox='0 0 100 50' height='40'", "80 40", "60 30", "120 60"],
    ]) {
      expect([
        attributes,
        ...["", 'width="60"', 'height="60"'].map(place => areaOf(place, attributes)),
      ]).toEqual([attributes, ...areas.map(area => `[0 0 ${area}] W`)]);
    }
  });

  it("are left out if they are not in the file, or cannot be read", () => {
    for (const data of [
      "photo.png",
      "https://example.com/a.png",
      "data:image/png;base64,AAAA",
      "data:,%",
    ]) {
      expect(image('width="9" height="9"', data)).toEqual([]);
    }
  });
});
