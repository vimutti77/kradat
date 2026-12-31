import { bytesOf, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { contentOf, newPage, svgOf } from "../../fixtures/svg/drawn";
import { createPdf } from "../document/create";
import { loadPdf } from "../document/load";
import { addPage } from "../document/pages";
import { savePdf } from "../document/save";
import type { Place } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawStamp } from "../graphics/draw-image";
import { drawText } from "../graphics/draw-text";
import { extractImages } from "../graphics/page-image";
import { createStamp } from "../graphics/stamp";
import type { PdfPlugin } from "../plugins/plugins";
import type { PdfError } from "../syntax/errors";
import { toDict } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { drawSvg, type DrawSvgOptions } from "./draw-svg";
import { loadSvg } from "./svg-file";

const NS = 'xmlns="http://www.w3.org/2000/svg"';
/** Twice as wide as high: 80 × 40 pixels, or 60 × 30 points */
const LOGO = '<svg width="80" height="40"><rect width="80" height="40"/></svg>';

function placed(place: Place, options: DrawSvgOptions = {}): string[] {
  const page = newPage();

  drawSvg(page, { svg: LOGO, ...place }, options);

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
    expect(() => drawSvg(newPage(), { svg: "<html/>", x: 0, y: 0 })).toThrow(
      "This is not an SVG file",
    );
    expect(() => drawSvg(newPage(), { svg: MANY, x: 0, y: 0 })).toThrow("too many copies");
  });

  it("are left out otherwise, as far as they cannot be drawn", () => {
    const errors: PdfError[] = [];
    const pdf = createPdf({ onError: error => errors.push(error) });
    const [page, other] = [addPage(pdf), addPage(pdf)];

    expect(drawSvg(page, { svg: "<html/>", x: 5, y: 6 }, { width: 7 })).toEqual({
      ...{ x: 5, y: 6, width: 7, height: 7 },
    });
    expect(contentOf(page)).toEqual([]);

    drawSvg(other, { svg: MANY, x: 0, y: 0 });
    expect(contentOf(other)).toContain("[0 0 7 8] f");
    expect(errors.map(({ code }) => code)).toEqual(["invalid-file", "too-large"]);

    // What comes after it is where it should be
    const at = { x: 20, y: 30 };

    drawText(other, { text: "After it", ...at });

    const [line] = extractText(loadPdf(savePdf(pdf)).pages[1]).lines;

    expect([line.text, Math.round(line.box.x)]).toEqual(["After it", at.x]);
  });
});

describe("Parts that cannot be drawn", () => {
  /** What `onWarning` hears of a file with this in it */
  function toldAbout(content: string, root = NS): string[] {
    const warnings: PdfError[] = [];
    const pdf = createPdf({ onWarning: warning => warnings.push(warning) });

    drawSvg(addPage(pdf), {
      svg: `<svg ${root} width="80" height="40">${content}</svg>`,
      x: 0,
      y: 0,
    });

    return warnings.map(({ code, message }) =>
      `${code}: ${message}`.replace(
        "unsupported: An SVG file has parts that Kradat cannot draw: ",
        "",
      ),
    );
  }

  const RECT = '<rect width="9" height="9"/>';
  const BLUR = '<filter id="blur"><feGaussianBlur stdDeviation="3"/></filter>';
  const HTML = '<foreignObject width="9" height="9"><p>Hello</p></foreignObject>';

  it("are a warning that names them, also during development", () => {
    const warn = console.warn;
    const warnings: string[] = [];

    console.warn = (text: string) => void warnings.push(text);

    try {
      const page = newPage();
      const file = `<svg ${NS}>${BLUR}<g filter="url(#blur)">${RECT}</g>${HTML}</svg>`;

      drawSvg(page, { svg: file, x: 0, y: 0 });
      drawSvg(page, { svg: file, x: 0, y: 50 });

      // The rest is there
      expect(contentOf(page).filter(line => line.includes("[0 0 9 9] f"))).toHaveLength(2);
    } finally {
      console.warn = warn;
    }

    expect(warnings).toEqual([
      'kradat: An SVG file has parts that Kradat cannot draw: filter "url(#blur)", foreignObject. ' +
        "Kradat draws the image without them",
    ]);
  });

  it("are filters", () => {
    const [blur] = toldAbout(`<g style="filter: blur(2px)">${RECT}${RECT}</g>`);

    expect(blur).toBe('filter "blur(2px)"');
    expect(toldAbout(`<g filter="url(other.svg#blur)">${RECT}</g>`)).toHaveLength(1);
    // Also in what others refer to
    expect(
      toldAbout(`${BLUR}<mask id="m"><g filter="url(#blur)">${RECT}</g></mask>
        <g mask="url(#m)">${RECT}</g>`),
    ).toEqual(['filter "url(#blur)"']);
  });

  it("are pictures that no plugin can read", () => {
    const svg =
      '<svg width="9" height="9"><image href="data:image/webp;base64,UklGRg==" width="9"/></svg>';
    const warnings: string[] = [];
    const draw = (plugins: PdfPlugin[]) => {
      const pdf = createPdf({ plugins, onWarning: ({ message }) => warnings.push(message) });
      const page = addPage(pdf);

      drawSvg(page, { svg, x: 0, y: 0 });

      return extractImages(page).length;
    };
    const imageDecoder = {
      canDecode: ([first]: Uint8Array) => first === 0x52,
      decode: () => ({ width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3, 255) }),
    };

    expect(draw([{ name: "webp", imageDecoder }])).toBe(1);
    expect(warnings).toEqual([]);
    expect(draw([])).toBe(0);
    expect(warnings).toHaveLength(1);
  });

  it("are pictures and copies that are not in the file", () => {
    const secret = "https://example.com/a.png?key=secret";

    expect(toldAbout(`<image href="${secret}" width="9" height="9"/>`)).toEqual([
      'image "https://example.com/a.png"',
    ]);
    expect(
      toldAbout('<image href="data:image/webp;base64,UklGRg==" width="9" height="9"/>'),
    ).toEqual(['image "data:image/webp"']);
    expect(toldAbout('<use href="icons.svg#cart"/><use href="b.svg#c"/>')).toEqual([
      'use "icons.svg#cart"',
    ]);
    expect(toldAbout(`<image href="${"a".repeat(200)}"/>`)).toEqual([
      `image "${"a".repeat(100)}…"`,
    ]);

    // In a picture of the picture
    const inner = encodeURIComponent(`<svg ${NS} width="9" height="9">${HTML}</svg>`);

    expect(toldAbout(`<image href="data:image/svg+xml,${inner}"/>`)).toEqual(["foreignObject"]);
  });

  it("are HTML that has no text for others", () => {
    const other = '<text y="9">Hello</text>';

    expect(toldAbout(HTML)).toEqual(["foreignObject"]);
    expect(toldAbout(`<switch>${HTML}</switch>`)).toEqual(["foreignObject"]);
    expect(toldAbout(`<switch>${HTML}${other}</switch>`)).toEqual([]);
  });

  it("are not those that nobody would see", () => {
    const unseen = [
      `<g filter="none">${RECT}</g>`,
      // Browsers do without it as well
      `<g filter="url(#missing)">${RECT}</g>`,
      `${BLUR}<g filter="url(#blur)" opacity="0">${RECT}</g>`,
      `<g display="none">${HTML}</g>`,
      `<g visibility="hidden">${HTML}<image href="a.png"/></g>`,
      `<defs>${HTML}</defs>`,
      '<foreignObject width="9" height="9"> </foreignObject>',
      HTML.replace("<foreignObject", '<foreignObject requiredExtensions="http://ns.adobe.com/"'),
      '<image width="9" height="9"/><image href=" "/><use href="#missing"/><use/>',
      '<image href="a.png" width="0" height="9"/>',
    ];

    expect(unseen.flatMap(content => toldAbout(content))).toEqual([]);
  });
});

describe("drawSvg", () => {
  it("draws a file at a place, as large as it says", () => {
    const page = newPage();

    expect(drawSvg(page, { svg: LOGO, x: 5, y: 6 })).toEqual({ x: 5, y: 6, width: 60, height: 30 });
    expect(contentOf(page)).toEqual([
      ...["1 0 0 1 5 6 cm", "0.75 0 0 0.75 0 0 cm", "[0 0 80 40] W"],
      ...["0 0 0 rg", "[0 0 80 40] f"],
    ]);
  });

  it("can make it larger", () => {
    const boxOf = (options: DrawSvgOptions) =>
      drawSvg(newPage(), { svg: LOGO, x: 10, y: 20 }, options);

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
    expect(placed({ x: 10, y: 20 }, { width: 40, height: 40, fit: "stretch" }).slice(0, 2)).toEqual(
      [...["1 0 0 1 10 20 cm", "0.5 0 0 1 0 0 cm"]],
    );
    expect(placed({ x: 10, y: 20 }, { width: 40, height: 40, fit: "cover" }).slice(0, 3)).toEqual([
      ...["1 0 0 1 10 20 cm", "[0 0 40 40] W", "1 0 0 1 -20 0 cm"],
    ]);
  });

  it("can turn it, and let what is behind it through", () => {
    expect(
      placed({ x: 5, y: 6 }, { rotate: 90, opacity: 0.5, blend: "Multiply" }).slice(0, 5),
    ).toEqual([
      ...["0 1 -1 0 5 6 cm", "opacity 0.5", "blend Multiply", "group (", "0.75 0 0 0.75 0 0 cm"],
    ]);
  });

  it("takes bytes, texts, or what was read before", () => {
    const svg = loadSvg(LOGO);
    const all = [LOGO, bytesOf(LOGO), new TextEncoder().encode(LOGO).buffer, svg, svg];
    const drawings = all.map(file => {
      const page = newPage();

      drawSvg(page, { svg: file, x: 0, y: 0 });

      return contentOf(page).join("\n");
    });

    expect(new Set(drawings).size).toBe(1);
    expect(() => drawSvg(newPage(), { svg: "Hello", x: 0, y: 0 })).toThrow(
      "This is not an SVG file",
    );
  });

  it("has a color for icons that have none", () => {
    const icon = (style: string, color?: Color): string[] => {
      const page = newPage();

      drawSvg(
        page,
        { svg: svgOf('<rect width="9" height="9" fill="currentColor"/>', style), x: 0, y: 0 },
        { color },
      );

      return contentOf(page).slice(-2, -1);
    };

    expect(icon("")).toEqual(["0 0 0 rg"]);
    expect(icon("", "#f00")).toEqual(["1 0 0 rg"]);
    expect(icon('color="blue"', "#f00")).toEqual(["0 0 1 rg"]);
  });

  it("is one picture for screen readers", () => {
    const text = svgOf('<rect width="5" height="5"/><text x="5">Total</text>');
    const tagsOf = (options: DrawSvgOptions): Array<string | undefined> => {
      const pdf = createPdf({ tagged: true });

      drawSvg(addPage(pdf), { svg: text, x: 0, y: 0 }, options);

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
    expect(tagsOf({ alt: "" })).toEqual([]);
    expect(tagsOf({ tag: "Artifact" })).toEqual([]);
    // It was decoration, as if nobody could have forgotten the words
    expect(tagsOf({})).toEqual(["Figure undefined 2"]);
  });

  it("draws in groups and on stamps", () => {
    const pdf = createPdf();
    const stamp = createStamp(pdf, { width: 60, height: 30 });

    drawSvg(stamp, { svg: LOGO, x: 0, y: 0 });

    const page = addPage(pdf, { size: { width: 75, height: 75 } });

    drawStamp(page, { stamp, x: 0, y: 0 });
    drawGroup(page, { x: 10 }, group => {
      drawSvg(group, { svg: LOGO, x: 0, y: 0 });
    });

    expect(contentOf(page).filter(line => line === "[0 0 80 40] f")).toHaveLength(2);
    expect(textOf(savePdf(pdf)).slice(0, 5)).toBe("%PDF-");
  });
});
