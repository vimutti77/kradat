/** An SVG file with what its elements refer to. */

import { type Box, Matrix } from "../graphics/matrix";
import { plainBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { StyleSheet } from "./css";
import { Styles } from "./style";
import { type LengthContext, lengthOf, numbersOf } from "./values";
import { allElements, parseXml, textOf, type XmlElement } from "./xml";

/** Pixels, as SVG files count them, to points */
export const POINTS = 72 / 96;

/** What browsers take if a file does not say how large it is */
const DEFAULT_SIZE = { width: 300, height: 150 };

/** A drawing from an SVG file. You can use it as often as you like. */
export class Svg {
  /** The width in points, according to the file, or to the width of its drawing area */
  readonly width: number;
  /** The height in points, according to the file, or to the height of its drawing area */
  readonly height: number;
  /** @internal */
  readonly root: XmlElement;
  /** @internal */
  readonly styles: Styles;
  /** @internal Whether something in it is mixed with what is behind it */
  readonly hasBlending: boolean;
  /** @internal The selectors and conditions of its style sheets that Kradat does not know */
  readonly unknownRules: ReadonlySet<string>;
  private readonly ids = new Map<string, XmlElement>();

  /** @internal */
  constructor(
    root: XmlElement,
    /** @internal Whether the file ends too early, such as after an upload that was interrupted */
    readonly isCut: boolean,
  ) {
    const sheet = new StyleSheet();

    this.root = root;
    this.styles = new Styles(sheet);

    let hasBlending = false;

    for (const element of allElements(root)) {
      const id = element.attributes.get("id");

      if (id !== undefined && !this.ids.has(id)) {
        this.ids.set(id, element);
      }

      const type = element.attributes.get("type")?.trim() ?? "";
      const css = element.name === "style" ? textOf(element) : element.attributes.get("style");

      hasBlending ||= /mix-blend-mode/i.test(css ?? "");

      if (element.name === "style" && css && /^(?:text\/css)?$/i.test(type)) {
        sheet.add(css, element.attributes.get("media"));
      }
    }

    this.hasBlending = hasBlending;
    this.unknownRules = sheet.unknown;

    const { width, height } = this.size;

    this.width = width * POINTS;
    this.height = height * POINTS;
  }

  /** @internal The element that an attribute such as `href="#logo"` or `fill="url(#logo)"` names. */
  find(link: string | undefined): XmlElement | undefined {
    const id = /^\s*(?:url\(\s*["']?)?#([^"')]+)/.exec(link ?? "")?.[1];

    return id === undefined ? undefined : this.ids.get(id.trim());
  }

  /** @internal In pixels. Without a height, it follows from the width, and the other way round. */
  get size(): { width: number; height: number } {
    const box = viewBoxOf(this.root);
    const [width, height] = this.lengths();

    return box
      ? {
          width: width ?? (height === undefined ? box.width : (height * box.width) / box.height),
          height: height ?? (width === undefined ? box.height : (width * box.height) / box.width),
        }
      : { width: width ?? DEFAULT_SIZE.width, height: height ?? DEFAULT_SIZE.height };
  }

  /** @internal Whether the file says how large it is. Otherwise, `size` is what browsers take for a page. */
  get hasSize(): boolean {
    return !!viewBoxOf(this.root) || this.lengths().some(length => length !== undefined);
  }

  /** The width and the height of the first element. Undefined if they depend on something else */
  private lengths(): Array<number | undefined> {
    const { attributes } = this.root;
    const style = this.styles.of(this.root);

    return (["width", "height"] as const).map(side => {
      const text = style.get(side) ?? attributes.get(side);
      const length = text?.includes("%")
        ? undefined
        : lengthOf(text, style.context({ width: 0, height: 0 }));

      return length !== undefined && length > 0 ? length : undefined;
    });
  }
}

/**
 * Load an SVG file, to draw it several times with `drawSvg()`.
 *
 * @param file The bytes of the file, or its text
 * @example
 * const logo = k.loadSvg(svgFile);
 */
export function loadSvg(file: string | Uint8Array | ArrayBuffer): Svg {
  const text = typeof file === "string" ? file : decode(file);
  let isCut = false;
  const root = parseXml(text, () => {
    isCut = true;
  });

  if (root?.name !== "svg") {
    throw new PdfError(
      "invalid-file",
      `This is not an SVG file${text.includes("<") ? "" : ". Pass the contents of the file, and not its name"}`,
    );
  }

  return new Svg(root, isCut);
}

function decode(file: Uint8Array | ArrayBuffer): string {
  const bytes = plainBytes(file);

  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    throw new PdfError("invalid-file", "The SVG file is compressed (.svgz). Decompress it first");
  }

  const start = String.fromCharCode(...bytes.subarray(0, 200));
  const encoding = /^(?:\xff\xfe|<\0)/.test(start)
    ? "utf-16le"
    : /^(?:\xfe\xff|\0<)/.test(start)
      ? "utf-16be"
      : /^(?:\xef\xbb\xbf)?\s*<\?xml[^>]*?encoding\s*=\s*["']([-\w]+)["']/.exec(start)?.[1];

  try {
    return new TextDecoder(encoding ?? "utf-8").decode(bytes);
  } catch {
    // An encoding that does not exist
    return new TextDecoder().decode(bytes);
  }
}

/** The area that an element shows, in the units of what is in it. */
export function viewBoxOf(element: XmlElement): Box | undefined {
  const [x, y, width, height] = numbersOf(element.attributes.get("viewBox"));

  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** From the units of a `viewBox` to the area that it is shown in (https://www.w3.org/TR/SVG2/coords.html). */
export function fitInto(viewBox: Box, area: Box, align = "xMidYMid"): Matrix {
  const [, x = "Mid", y = "Mid"] = /x(Min|Mid|Max)Y(Min|Mid|Max)/.exec(align) ?? [];
  const [scaleX, scaleY] = [area.width / viewBox.width, area.height / viewBox.height];
  const isStretched = /^\s*(?:defer\s+)?none/.test(align);
  const scale = /\bslice\b/.test(align) ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const shares: Record<string, number> = { Min: 0, Mid: 0.5, Max: 1 };
  const [width, height] = isStretched ? [scaleX, scaleY] : [scale, scale];

  return Matrix.translate(-viewBox.x, -viewBox.y)
    .andThen(Matrix.scale(width, height))
    .andThen(
      Matrix.translate(
        area.x + (area.width - viewBox.width * width) * shares[x],
        area.y + (area.height - viewBox.height * height) * shares[y],
      ),
    );
}

/** The area of an element with `x`, `y`, `width` and `height`. */
export function areaOf(
  { attributes }: XmlElement,
  context: LengthContext,
  otherwise: Partial<Box> = {},
): Box {
  const length = (name: "x" | "y" | "width" | "height"): number =>
    lengthOf(
      attributes.get(name),
      context,
      name === "x" || name === "width" ? "width" : "height",
    ) ??
    otherwise[name] ??
    0;

  return { x: length("x"), y: length("y"), width: length("width"), height: length("height") };
}
