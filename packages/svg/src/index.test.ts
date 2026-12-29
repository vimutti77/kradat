import { bytesOf, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { type Color, PdfDocument, PdfError, toDict } from "kradat";

import { contentOf, newPage, svgOf } from "./drawn";
import { drawSvg, Svg, type SvgOptions } from "./index";

/** Twice as wide as high: 80 × 40 pixels, or 60 × 30 points */
const LOGO = '<svg width="80" height="40"><rect width="80" height="40"/></svg>';

function placed(options: SvgOptions): string[] {
  const page = newPage();

  drawSvg(page, LOGO, options);

  return contentOf(page);
}

describe("Files that cannot be drawn", () => {
  const levels = Array.from({ length: 5 }, (_, i) => {
    const inner = i
      ? `<use href="#g${i - 1}"/>`.repeat(10)
      : `<path d="M0 0${"h1".repeat(5000)}"/>`;

    return `<g id="g${i}">${inner}</g>`;
  });
  const MANY = `<svg><rect width="7" height="8"/><defs>${levels.join("")}</defs>
    <use href="#g4" x="1" opacity="0.5"/></svg>`;

  it("are an error during development", () => {
    // Tests count as that
    expect(() => drawSvg(newPage(), "<html/>", { x: 0, y: 0 })).toThrow("Not an SVG file");
    expect(() => drawSvg(newPage(), MANY, { x: 0, y: 0 })).toThrow("too many copies");
  });

  it("are left out otherwise, as far as they cannot be drawn", () => {
    const errors: PdfError[] = [];
    const pdf = PdfDocument.create({ onError: error => errors.push(error) });
    const [page, other] = [pdf.addPage(), pdf.addPage()];

    expect(drawSvg(page, "<html/>", { x: 5, y: 6, width: 7 })).toEqual({
      ...{ x: 5, y: 6, width: 7, height: 7 },
    });
    expect(contentOf(page)).toEqual([]);

    drawSvg(other, MANY, { x: 0, y: 0 });
    expect(contentOf(other)).toContain("[0 0 7 8] f");
    expect(errors.map(({ code }) => code)).toEqual(["invalid-file", "too-large"]);

    // What comes after it is where it should be
    const at = { x: 20, y: 30 };

    other.drawText("After it", at);

    const [line] = PdfDocument.load(pdf.save()).pages[1].readText().lines;

    expect([line.text, Math.round(line.box.x)]).toEqual(["After it", at.x]);
  });
});

describe("drawSvg", () => {
  it("draws a file at a place, as large as it says", () => {
    const page = newPage();

    expect(drawSvg(page, LOGO, { x: 5, y: 6 })).toEqual({ x: 5, y: 6, width: 60, height: 30 });
    expect(contentOf(page)).toEqual([
      ...["1 0 0 1 5 6 cm", "0.75 0 0 0.75 0 0 cm", "[0 0 80 40] W"],
      ...["0 0 0 rg", "[0 0 80 40] f"],
    ]);
  });

  it("can make it larger", () => {
    const boxOf = (options: Partial<SvgOptions>) =>
      drawSvg(newPage(), LOGO, { x: 10, y: 20, ...options });

    expect(boxOf({ width: 40 })).toEqual({ x: 10, y: 20, width: 40, height: 20 });
    expect(boxOf({ height: 20 })).toEqual({ x: 10, y: 20, width: 40, height: 20 });
    // In the middle of the area, like pictures
    expect(boxOf({ width: 40, height: 40 })).toEqual({ x: 10, y: 30, width: 40, height: 20 });
    expect(boxOf({ width: 40, height: 40, fit: "stretch" })).toEqual({
      ...{ x: 10, y: 20, width: 40, height: 40 },
    });
    expect(boxOf({ width: 40, height: 40, fit: "cover" })).toEqual({
      ...{ x: 10, y: 20, width: 40, height: 40 },
    });
    expect(placed({ x: 10, y: 20, width: 40, height: 40, fit: "stretch" }).slice(0, 2)).toEqual([
      ...["1 0 0 1 10 20 cm", "0.5 0 0 1 0 0 cm"],
    ]);
    expect(placed({ x: 10, y: 20, width: 40, height: 40, fit: "cover" }).slice(0, 3)).toEqual([
      ...["1 0 0 1 10 20 cm", "[0 0 40 40] W", "1 0 0 1 -20 0 cm"],
    ]);
  });

  it("can turn it, and let what is behind it through", () => {
    expect(placed({ x: 5, y: 6, rotate: 90, opacity: 0.5, blend: "multiply" }).slice(0, 5)).toEqual(
      [...["0 1 -1 0 5 6 cm", "opacity 0.5", "blend Multiply", "group (", "0.75 0 0 0.75 0 0 cm"]],
    );
  });

  it("takes bytes, texts, or what was read before", () => {
    const svg = Svg.load(LOGO);
    const all = [LOGO, bytesOf(LOGO), new TextEncoder().encode(LOGO).buffer, svg, svg];
    const drawings = all.map(file => {
      const page = newPage();

      drawSvg(page, file, { x: 0, y: 0 });

      return contentOf(page).join("\n");
    });

    expect(new Set(drawings).size).toBe(1);
    expect(() => drawSvg(newPage(), "Hello", { x: 0, y: 0 })).toThrow("Not an SVG file");
  });

  it("has a color for icons that have none", () => {
    const icon = (style: string, color?: Color): string[] => {
      const page = newPage();

      drawSvg(page, svgOf('<rect width="9" height="9" fill="currentColor"/>', style), {
        ...{ x: 0, y: 0, color },
      });

      return contentOf(page).slice(-2, -1);
    };

    expect(icon("")).toEqual(["0 0 0 rg"]);
    expect(icon("", "#f00")).toEqual(["1 0 0 rg"]);
    expect(icon('color="blue"', "#f00")).toEqual(["0 0 1 rg"]);
  });

  it("is one picture for screen readers", () => {
    const text = svgOf('<rect width="5" height="5"/><text x="5">Total</text>');
    const tagsOf = (options: Partial<SvgOptions>): Array<string | undefined> => {
      const pdf = PdfDocument.create({ tagged: true });

      drawSvg(pdf.addPage(), text, { x: 0, y: 0, ...options });

      return (
        pdf.tags.dict.array("K")?.map(kid => {
          const element = toDict(kid);

          return `${element?.name("S")} ${element?.text("Alt")} ${element?.array("K")?.length}`;
        }) ?? []
      );
    };

    // Not a picture with a paragraph next to it
    expect(tagsOf({ alt: "The total" })).toEqual(["Figure The total 2"]);
    expect(tagsOf({ tag: "Div" })).toEqual(["Div undefined 1"]);
    // Without words, it is decoration
    expect(tagsOf({})).toEqual([]);
  });

  it("draws in groups and on stamps", () => {
    const pdf = PdfDocument.create();
    const stamp = pdf.createStamp({ width: 60, height: 30 });

    drawSvg(stamp, LOGO, { x: 0, y: 0 });

    const page = pdf.addPage({ size: { width: 75, height: 75 } });

    page.drawStamp(stamp, { x: 0, y: 0 });
    page.drawGroup({ x: 10 }, group => {
      drawSvg(group, LOGO, { x: 0, y: 0 });
    });

    expect(contentOf(page).filter(line => line === "[0 0 80 40] f")).toHaveLength(2);
    expect(textOf(pdf.save()).slice(0, 5)).toBe("%PDF-");
  });
});
