/** For the tests: what the PDF of an SVG file draws, in a form that is easy to compare. */

import { createPdf } from "../../src/document/create";
import type { PdfPage } from "../../src/document/page";
import { addPage } from "../../src/document/pages";
import type { PdfError } from "../../src/syntax/errors";
import { PdfDict, PdfRef, PdfStream } from "../../src/syntax/values";
import { drawSvg, type DrawSvgOptions } from "../../src/svg/draw-svg";

/** A page that is 100 × 100 pixels large */
export const newPage = (onWarning?: (warning: PdfError) => void): PdfPage =>
  addPage(createPdf({ onWarning }), { size: { width: 75, height: 75 } });

/** An SVG file that is as large as this page. */
export const svgOf = (inside: string, attributes = ""): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" ${attributes}>${inside}</svg>`;

/** What a drawing without a size of its own has in it, in pixels. */
export function drawn(inside: string, options: Partial<DrawSvgOptions> = {}): string[] {
  const page = newPage(warning => {
    // Tests look at what is drawn, and index.test.ts at the warnings about what is not
    if (!warning.message.startsWith("An SVG file has parts that Kradat cannot draw")) {
      throw warning;
    }
  });

  drawSvg(page, { svg: svgOf(inside, 'overflow="visible"'), x: 0, y: 0 }, options);

  const [scale, ...lines] = contentOf(page);

  if (scale !== "0.75 0 0 0.75 0 0 cm") {
    throw new Error(`The size comes first, and not ${scale}`);
  }

  return lines;
}

/**
 * What a page has on it, without what turns it upside down. Each shape is one line, and boxes are
 * `[left top right bottom]`. What belongs to a group, a mask or a tile stands between brackets.
 */
export function contentOf(page: PdfPage): string[] {
  page.context.settle();

  const contents = page.dict.array("Contents") ?? [page.dict.raw("Contents")];

  return contents
    .map(content => (content instanceof PdfRef ? content.value : content))
    .flatMap(stream =>
      stream instanceof PdfStream ? linesOf(stream, page.dict.dict("Resources")) : [],
    )
    .slice(1);
}

const shorten = (value: number): number => Math.round(value * 1e4) / 1e4;

function linesOf(stream: PdfStream, resources = stream.dict.dict("Resources")): string[] {
  const lines: string[] = [];
  let path: string[] = [];

  for (const line of new TextDecoder("latin1").decode(stream.data).split("\n")) {
    const parts = line.split(" ");
    const operator = parts.at(-1) ?? "";
    const name = parts.at(-2)?.slice(1) ?? "";
    const find = (kind: string): PdfDict | undefined => resources?.dict(kind)?.dict(name);
    const findStream = (kind: string): PdfStream | undefined => resources?.dict(kind)?.stream(name);

    switch (operator) {
      case "":
      case "q":
      case "Q":
      case "BT":
      case "ET":
      case "cs":
        break;
      case "m":
      case "l":
      case "c":
      case "h":
      case "W":
      case "W*":
        path.push(line);
        break;
      case "re": {
        const [x, y, width, height] = parts.map(Number);

        path.push(`[${[x, y, x + width, y + height].map(shorten).join(" ")}]`);
        break;
      }
      case "f":
      case "f*":
      case "S":
      case "B":
      case "B*":
      case "n":
        lines.push(
          [...path, operator]
            .join(" ")
            .replace(/^(\S+) (\S+) m (\S+) \2 l \3 (\S+) l \1 \4 l h/, "[$1 $2 $3 $4]")
            .replace(/ n$/, ""),
        );
        path = [];
        break;
      case "gs": {
        const state = find("ExtGState");
        const mask = state?.dict("SMask")?.stream("G");

        lines.push(
          ...(state?.number("ca") !== 1 ? [`opacity ${state?.number("ca")}`] : []),
          ...(state?.name("BM") !== "Normal" ? [`blend ${state?.name("BM")}`] : []),
          ...(mask ? ["mask (", ...linesOf(mask), ")"] : []),
        );
        break;
      }
      case "Do": {
        const object = findStream("XObject");
        const isIsolated = object?.dict.dict("Group")?.has("I");

        lines.push(
          ...(object?.dict.name("Subtype") === "Form"
            ? [isIsolated ? "isolated (" : "group (", ...linesOf(object), ")"]
            : [`image ${object?.dict.number("Width")} × ${object?.dict.number("Height")}`]),
        );
        break;
      }
      case "scn": {
        const tile = findStream("Pattern");

        lines.push(
          `tile ${tile?.dict.numbers("BBox")?.slice(2).join(" × ")} at ${tile?.dict.numbers("Matrix")?.join(" ")} (`,
          ...(tile ? linesOf(tile) : []),
          ")",
        );
        break;
      }
      case "sh": {
        const shading = find("Shading");
        const all = shading?.dict("Function");
        const [x = 0, y = 0] = shading?.numbers("Coords") ?? [];
        let colors = "";

        for (const part of all?.array("Functions") ?? [all]) {
          const [from = "", to = ""] = ["C0", "C1"].map(end =>
            part instanceof PdfDict ? part.numbers(end)?.map(shorten).join(" ") : undefined,
          );

          // Where the color changes at once, there are two lines between them
          colors +=
            colors.endsWith(from) && colors ? ` | ${to}` : `${colors && " || "}${from} | ${to}`;
        }

        lines.push(
          (shading?.number("ShadingType") === 2 ? "linear" : "radial") +
            (x !== 0 || y !== 0 ? ` from ${shorten(x)} ${shorten(y)}` : "") +
            `: ${colors}`,
        );
        break;
      }
      case "Tf":
        lines.push(
          `${resources?.dict("Font")?.dict(parts[0].slice(1))?.name("BaseFont")} ${parts[1]}`,
        );
        break;
      default:
        lines.push(line);
    }
  }

  return lines;
}
