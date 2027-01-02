/** Draws the texts of an SVG file (https://www.w3.org/TR/SVG2/text.html). */

import { isList } from "../fonts/font";
import type { Canvas } from "../graphics/canvas";
import { drawText, layoutText } from "../graphics/draw-text";
import { type Box, Matrix } from "../graphics/matrix";
import type { FontChoice, TextLayout, TextOptions } from "../graphics/text-layout";
import { splitAt } from "./css";
import { type Fill, isForUs, orderOf, type Painter, sharedColors, type Viewport } from "./draw";
import { hrefOf } from "./gradient";
import { type Outline, outlineOf, outlineOfPath } from "./outline";
import type { Style } from "./style";
import { type LengthContext, lengthOf, numbersOf, shareOf } from "./values";
import { isElement, type XmlElement } from "./xml";

type Fonts = FontChoice | readonly FontChoice[];

/** Which fonts to write with */
export interface FontMap {
  /** For texts in a font that is not below */
  usual: Fonts | undefined;
  /** By the names that the file has for them, such as `Inter` or `Inter bold italic` */
  named: Readonly<Record<string, Fonts>>;
}

/** A letter with its marks, and where it is */
interface Letter {
  text: string;
  style: Style;
  /** Where it has to be, if the file says so */
  x: number | undefined;
  y: number | undefined;
  /** How far to move it, and what comes after it */
  dx: number;
  dy: number;
  rotate: number;
  /** How far to lift it from its line */
  rise: number;
  /** What it is written along, if that is no straight line */
  path: TextPath | undefined;
  /** How long the text of an element has to be */
  fit: Fit | undefined;
  /** The elements around it that can be seen through, from the outside. Each is one drawing */
  fades: readonly Fade[];
}

interface Fade {
  opacity: number;
}

interface Fit {
  length: number;
  /** Whether letters are made wider, and not only the space between them */
  isStretched: boolean;
  /** How many letters that is for */
  letters: number;
}

interface TextPath {
  at: ReturnType<Outline["walk"]>;
  /** Where the text starts on it */
  start: number;
  length: number;
}

/** Letters with the same look, one after another */
interface Piece extends Letter {
  /** With the spaces at its end */
  width: number;
  /** What comes after it, where letters are on their own */
  gap: number;
  /** How many times as wide its letters are */
  stretch: number;
  /** What to draw, one on top of the other */
  coats: Array<{ paint: Fill; layout: TextLayout }>;
}

const PARTS = new Set(["tspan", "a", "textPath"]);

/** Where the other lines of a text are, as parts of its size. Most fonts are like that */
const BASELINES: Record<string, number> = { middle: 0.26, mathematical: 0.45, hanging: 0.75 };

/** Letters that stand upright in lines that go down */
const UPRIGHT =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}、。〇！，．？]/u;

/** A piece, and where its first letter stands */
interface Place {
  piece: Piece;
  x: number;
  y: number;
  /** In degrees */
  rotate: number;
}

export function drawTextElement(
  painter: Painter,
  element: XmlElement,
  style: Style,
  viewport: Viewport,
): void {
  const places = placesOf(painter, element, style, viewport);
  const box = boxAround(places);

  if (box) {
    drawPlaces(painter, places, box, viewport);
  }
}

/** @param depth How many of the elements that can be seen through are drawn already */
function drawPlaces(
  painter: Painter,
  places: readonly Place[],
  box: Box,
  viewport: Viewport,
  depth = 0,
): void {
  for (let start = 0; start < places.length;) {
    const { fades } = places[start].piece;
    let end = start + 1;

    if (depth < fades.length) {
      const fade = fades[depth];

      while (end < places.length && places[end].piece.fades[depth] === fade) {
        end++;
      }

      const inside = places.slice(start, end);

      if (fade.opacity > 0) {
        painter.group({ opacity: fade.opacity }, () => {
          drawPlaces(painter, inside, box, viewport, depth + 1);
        });
      }
    } else {
      drawPlace(painter, places[start], box, viewport);
    }

    start = end;
  }
}

function drawPlace(
  painter: Painter,
  { piece, x, y, rotate }: Place,
  box: Box,
  viewport: Viewport,
): void {
  if (piece.style.choice("visibility", "hidden", "collapse")) {
    return;
  }

  for (const { paint, layout } of piece.coats) {
    const written = { layout, x, y };
    const look = { rotate, baseline: true };
    const transform = stretched(piece.stretch, { x, y, rotate });

    if ("color" in paint) {
      painter.group({ transform }, () => {
        drawText(painter.canvas, written, { ...look, opacity: paint.opacity });
      });
    } else {
      const mask = (canvas: Canvas): void => {
        painter.group({ transform }, () => drawText(canvas, written, look));
      };

      painter.fillArea({ mask }, paint, { box, area: box }, piece.style, viewport);
    }
  }
}

/** Makes something wider in the direction that it is written in. */
function stretched(times: number, { x, y, rotate }: Pick<Place, "x" | "y" | "rotate">): Matrix {
  const place = Matrix.rotate(rotate).andThen(Matrix.translate(x, y));

  return times === 1 || !place.inverse
    ? Matrix.identity
    : place.inverse.andThen(Matrix.scale(times, 1)).andThen(place);
}

/** The box around a text, by the size of its fonts. */
export const boxOfText = (...text: Parameters<typeof placesOf>): Box | undefined =>
  boxAround(placesOf(...text));

function placesOf(
  painter: Painter,
  element: XmlElement,
  style: Style,
  viewport: Viewport,
): Place[] {
  const letters = new LetterReader(viewport, painter).read(element, style);

  painter.count(letters.length);

  const places: Place[] = [];
  let [x, y, along] = [0, 0, 0];

  const isDown = /^(?:tb|vertical)/i.test(style.get("writing-mode") ?? "");

  for (const chunk of chunksOf(letters)) {
    const pieces = piecesOf(chunk, painter, viewport, isDown);
    const [first] = pieces;
    const isBackward = first.style.choice("direction", "rtl") !== undefined;
    const [start, end] = extentOf(pieces, isDown);
    const anchor = first.style.choice("text-anchor", "middle", "end") ?? "start";
    const share = { start: 0, middle: 0.5, end: 1 }[anchor];
    const { path } = first;
    // How far the text goes back from where it is put
    const back = start + (end - start) * (isBackward && !isDown && !path ? 1 - share : share);

    if (path) {
      along = placeAlong(path, pieces, (first.x ?? along) - back, places);
      ({ x, y } = path.at(path.length) ?? { x, y });
      continue;
    }

    if (isDown) {
      x = first.x ?? x;
      y = (first.y ?? y) - back;

      for (const piece of pieces) {
        x += piece.dx;
        y += piece.dy;
        places.push(placeDown(piece, x, y));
        y += piece.width + piece.gap;
      }

      continue;
    }

    x = (first.x ?? x) + first.dx - back;
    y = first.y ?? y;

    // From right to left, the first one is the last one from the left
    for (const [i, piece] of (isBackward ? pieces.toReversed() : pieces).entries()) {
      x += i === 0 ? 0 : piece.dx;
      y += piece.dy;
      places.push({ piece, x, y: y - piece.rise, rotate: piece.rotate });
      x += piece.width + piece.gap;
    }
  }

  return places;
}

/** Where letters start and end, from where the first one is without its own `dx`. */
function extentOf(pieces: readonly Piece[], isDown: boolean): [start: number, end: number] {
  let [start, end, at] = [0, 0, 0];

  for (const [i, { dx, dy, width, gap }] of pieces.entries()) {
    at += i === 0 ? 0 : isDown ? dy : dx;
    start = Math.min(start, at);
    at += width + gap;
    end = Math.max(end, at);
  }

  return [start, end];
}

/** Letters have their middle on a line that goes down. Those of most languages lie on their side. */
function placeDown(piece: Piece, x: number, y: number): Place {
  const { text, rise, width, style, rotate } = piece;
  const { fontSize } = style;

  if (!UPRIGHT.test(text)) {
    return { piece, x: x - 0.35 * fontSize + rise, y, rotate: rotate + 90 };
  }

  // These signs are in the corner on the other side of their square
  const [right, up] = /^[、。，．]/.test(text) ? [0.6, 0.6] : [0, 0];

  return {
    ...{ piece, rotate },
    x: x - width / 2 + rise + right * fontSize,
    // Such letters go down below their line by an eighth of their size
    y: y + (0.88 - up) * fontSize,
  };
}

/** Each letter stands on the line with its middle (https://www.w3.org/TR/SVG2/text.html#TextpathLayoutRules). */
function placeAlong(
  { at, start }: TextPath,
  pieces: readonly Piece[],
  from: number,
  places: Place[],
): number {
  let [along, down] = [start + from, 0];

  for (const piece of pieces) {
    const { width, gap, dx, dy, rise } = piece;

    along += dx;
    down += dy;

    const point = at(along + width / 2);

    along += width + gap;

    // There is no more room for the others
    if (point) {
      const corner = Matrix.rotate(point.angle)
        .andThen(Matrix.translate(point.x, point.y))
        .apply({ x: -width / 2, y: down - rise });

      places.push({ piece, ...corner, rotate: point.angle + piece.rotate });
    }
  }

  return along - start;
}

function boxAround(places: readonly Place[]): Box | undefined {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];

  for (const { piece, x, y, rotate } of places) {
    const { fontSize } = piece.style;
    const box = Matrix.rotate(rotate)
      .andThen(Matrix.translate(x, y))
      .applyToBox({ x: 0, y: -fontSize, width: piece.width, height: fontSize * 1.3 });

    left = Math.min(left, box.x);
    right = Math.max(right, box.x + box.width);
    top = Math.min(top, box.y);
    bottom = Math.max(bottom, box.y + box.height);
  }

  return left > right ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}

/** Finds the letters of a text, and what its elements say about each of them. */
class LetterReader {
  private readonly letters: Letter[] = [];
  /** The elements around the current letter, with their lists of places */
  private readonly around: Array<{
    count: number;
    places: Record<"x" | "y" | "dx" | "dy" | "rotate", readonly number[]>;
  }> = [];
  private isAfterSpace = true;
  /** Whether the last space can be left out */
  private isKept = false;
  private path: TextPath | undefined;
  private fit: Fit | undefined;
  private fades: readonly Fade[] = [];

  constructor(
    private readonly viewport: Viewport,
    private readonly painter: Painter,
  ) {}

  read(element: XmlElement, style: Style): Letter[] {
    this.readElement(element, style, 0);

    // Spaces at the end are left out, like those at the start
    const last = this.letters.at(-1);

    if (last?.text === " " && !this.isKept) {
      this.letters.pop();

      if (last.fit) {
        last.fit.letters--;
      }
    }

    return this.letters;
  }

  private readElement(element: XmlElement, style: Style, rise: number): void {
    const context = style.context(this.viewport);
    const list = (name: string, side: "width" | "height"): number[] =>
      (
        element.attributes
          .get(name)
          ?.trim()
          .split(/[\s,]+/) ?? []
      ).map(part => lengthOf(part, context, side) ?? 0);
    const isKept =
      spaceOf(element) === "preserve" ||
      style.choice("white-space", "pre", "pre-wrap", "break-spaces") !== undefined;
    // This is for parts of a line only
    const lifted = element.name === "text" ? 0 : rise + riseOf(style, context);
    const { path, fit, fades } = this;
    const length = lengthOf(element.attributes.get("textLength"), context, "width") ?? 0;
    const isStretched = element.attributes.get("lengthAdjust") === "spacingAndGlyphs";

    if (length > 0) {
      this.fit = { length, isStretched, letters: 0 };
    }

    this.around.push({
      count: 0,
      places: {
        ...{ x: list("x", "width"), y: list("y", "height") },
        ...{ dx: list("dx", "width"), dy: list("dy", "height") },
        rotate: numbersOf(element.attributes.get("rotate")),
      },
    });

    for (const child of element.children) {
      if (!isElement(child)) {
        this.addText(child, style, lifted, isKept);
      } else if (PARTS.has(child.name) && isForUs(child) && !(path && isPath(child))) {
        const own = this.painter.svg.styles.of(child, style);

        const opacity = shareOf(own.get("opacity")) ?? 1;

        this.painter.tellUnknown(own);
        this.path = isPath(child) ? this.pathOf(child, own) : path;
        this.fades = opacity < 1 ? [...fades, { opacity }] : fades;

        if (!own.choice("display", "none") && (this.path || !isPath(child))) {
          this.readElement(child, own, lifted);
        }

        this.path = path;
        this.fades = fades;
      }
    }

    this.around.pop();
    this.fit = fit;
  }

  /** What a `textPath` refers to. */
  private pathOf(element: XmlElement, style: Style): TextPath | undefined {
    const { svg } = this.painter;
    const context = style.context(this.viewport);
    const path = element.attributes.get("path");
    const target = path === undefined ? svg.find(hrefOf(element)) : undefined;
    const own = target && svg.styles.inFile(target);
    const matrix = target && own && this.painter.matrixOf(target, own, this.viewport);
    const drawn = target ? outlineOf(target, context) : outlineOfPath(path ?? "");
    const outline = matrix ? drawn?.transform(matrix) : drawn;

    if (!outline) {
      return undefined;
    }

    const { length } = outline;
    const given = Number(target?.attributes.get("pathLength")) || length;
    const start = element.attributes.get("startOffset");
    const offset = lengthOf(start, { ...context, width: given, height: given }, "width") ?? 0;

    return { at: outline.walk(), start: (offset * length) / given, length };
  }

  private addText(text: string, style: Style, rise: number, isKept: boolean): void {
    const gap = lengthOf(style.get("word-spacing"), style.context(this.viewport)) ?? 0;

    for (const [letter] of changeCase(text, style)
      .replace(/[\r\n\t]/g, " ")
      .matchAll(/\P{M}\p{M}*|\p{M}+/gsu)) {
      if (letter === " " && this.isAfterSpace && !isKept) {
        continue;
      }

      const isAfterWord = this.letters.at(-1)?.text === " ";

      this.isAfterSpace = letter === " ";
      this.isKept = isKept;
      this.letters.push({
        ...{ text: letter, style },
        ...{ x: this.place("x"), y: this.place("y") },
        ...{ dx: (this.place("dx") ?? 0) + (isAfterWord ? gap : 0), dy: this.place("dy") ?? 0 },
        rotate: this.rotation,
        ...{ rise, path: this.path, fit: this.fit, fades: this.fades },
      });

      if (this.fit) {
        this.fit.letters++;
      }

      for (const level of this.around) {
        level.count++;
      }
    }
  }

  /** What the innermost element says that has something for this letter. */
  private place(name: "x" | "y" | "dx" | "dy"): number | undefined {
    const level = this.around.findLast(({ places, count }) => count < places[name].length);

    return level?.places[name][level.count];
  }

  /** The last one goes on for all letters after it */
  private get rotation(): number {
    const level = this.around.findLast(({ places }) => places.rotate.length > 0);

    return level ? level.places.rotate[Math.min(level.count, level.places.rotate.length - 1)] : 0;
  }
}

function changeCase(text: string, style: Style): string {
  switch (style.choice("text-transform", "uppercase", "lowercase", "capitalize")) {
    case "uppercase":
      return text.toUpperCase();
    case "lowercase":
      return text.toLowerCase();
    case "capitalize":
      return text.replace(/(?<![\p{L}\p{M}\p{N}'’])\p{L}/gu, letter => letter.toUpperCase());
    default:
      return text;
  }
}

function riseOf(style: Style, context: LengthContext): number {
  const shift = style.get("baseline-shift")?.toLowerCase();
  const { fontSize } = context;

  switch (shift) {
    case undefined:
    case "baseline":
      return 0;
    case "sub":
      return -0.2 * fontSize;
    case "super":
      return 0.4 * fontSize;
    default:
      return lengthOf(shift, { ...context, width: fontSize, height: fontSize }) ?? 0;
  }
}

/** How far the line of a text is above the usual one. */
function baselineOf(style: Style, { lines: [line], height }: TextLayout): number {
  const own = style.get("alignment-baseline")?.toLowerCase();
  const name = own && !/^(?:auto|baseline)$/.test(own) ? own : style.get("dominant-baseline");
  const [above, below] = line ? [line.baseline, height - line.baseline] : [0, 0];

  switch (name?.toLowerCase()) {
    case "text-before-edge":
    case "before-edge":
    case "text-top":
      return above;
    case "text-after-edge":
    case "after-edge":
    case "text-bottom":
    case "ideographic":
      return -below;
    case "central":
      return (above - below) / 2;
    default:
      return (BASELINES[name?.toLowerCase() ?? ""] ?? 0) * style.fontSize;
  }
}

const isPath = ({ name }: XmlElement): boolean => name === "textPath";

/** What the innermost element says about spaces. */
function spaceOf(element: XmlElement): string | undefined {
  let next: XmlElement | undefined = element;

  while (next && !next.attributes.has("xml:space")) {
    next = next.parent;
  }

  return next?.attributes.get("xml:space");
}

/** Divide a text where the file says where it goes on. */
function chunksOf(letters: readonly Letter[]): Letter[][] {
  const chunks: Letter[][] = [];

  for (const letter of letters) {
    const last = chunks.at(-1);
    const { x, y, path } = letter;

    if (last && path === last[0].path && x === undefined && (path || y === undefined)) {
      last.push(letter);
    } else {
      chunks.push([letter]);
    }
  }

  return chunks;
}

/** Put letters together that can be written at once, and measure them. */
function piecesOf(
  chunk: readonly Letter[],
  painter: Painter,
  viewport: Viewport,
  isDown: boolean,
): Piece[] {
  const groups: Letter[] = [];

  for (const letter of chunk) {
    const last = groups.at(-1);

    if (
      !last ||
      letter.dx !== 0 ||
      letter.dy !== 0 ||
      letter.rotate !== 0 ||
      last.rotate !== 0 ||
      letter.path ||
      (isDown && (UPRIGHT.test(letter.text) || UPRIGHT.test(last.text))) ||
      letter.style !== last.style
    ) {
      groups.push({ ...letter });
    } else {
      last.text += letter.text;
    }
  }

  const lastOf = new Map(groups.map(group => [group.fit, group]));
  const measure = (spacing: (fit: Fit | undefined) => number): Piece[] =>
    groups.map(group => {
      const { style, text, path } = group;
      const { fontSize } = style;
      const isUpright = isDown && UPRIGHT.test(text);
      const own =
        lengthOf(
          style.get("letter-spacing"),
          style.context({ width: fontSize, height: fontSize }),
        ) ?? 0;
      const added = spacing(group.fit);
      const gap = own + added;
      // Nothing is added after the last letter
      const rest = lastOf.get(group.fit) === group ? added : 0;
      // What is next to a letter does not count for its middle
      const isAlone = isUpright || path !== undefined;
      const lines = [...style.all("text-decoration"), ...style.all("text-decoration-line")].join(
        " ",
      );
      const options: TextOptions = {
        font: fontsOf(style, painter.settings.fonts),
        // There are no letters without a size
        fontSize: Math.max(0.001, fontSize),
        letterSpacing: isAlone ? 0 : gap,
        features: style.choice("font-kerning", "none") && { kern: false },
        direction: style.choice("direction", "rtl") ?? "ltr",
        underline: /\bunderline\b/.test(lines),
        strikethrough: /\bline-through\b/.test(lines),
      };
      const coats = coatsOf(style, painter, viewport).map(({ paint, look }) => ({
        paint,
        layout: layoutText(painter.canvas, text, { ...options, ...look }),
      }));
      const usual = coats[0]?.layout ?? layoutText(painter.canvas, text, options);
      // Spaces at the end of a line have no width, but something can come after them here
      const { width } = / $/.test(text)
        ? layoutText(
            painter.canvas,
            text.replace(/ +$/, spaces => "\u00a0".repeat(spaces.length)),
            options,
          )
        : usual;

      return {
        ...{ ...group, coats, stretch: 1 },
        gap: isAlone ? gap - rest : 0,
        width: isUpright ? fontSize : isAlone ? width : width - rest,
        rise: group.rise - baselineOf(style, usual),
      };
    });
  const pieces = measure(() => 0);
  const widths = new Map<Fit, number>();
  const counts = new Map<Fit | undefined, number>();

  for (const { fit } of chunk) {
    counts.set(fit, (counts.get(fit) ?? 0) + 1);
  }

  for (const { fit, width, gap } of pieces) {
    if (fit) {
      widths.set(fit, (widths.get(fit) ?? 0) + width + gap);
    }
  }

  // The text is made as long as in the program that has made the file
  const spacings = new Map<Fit | undefined, number>();
  const stretches = new Map<Fit | undefined, number>();

  for (const [fit, width] of widths) {
    const isWhole = counts.get(fit) === fit.letters;

    if (isWhole && fit.isStretched && width > 0) {
      stretches.set(fit, fit.length / width);
    } else if (isWhole && !fit.isStretched && fit.letters > 1) {
      spacings.set(fit, (fit.length - width) / (fit.letters - 1));
    }
  }

  return (spacings.size > 0 ? measure(fit => spacings.get(fit) ?? 0) : pieces).map(piece => {
    const stretch = stretches.get(piece.fit) ?? 1;

    return { ...piece, stretch, width: piece.width * stretch, gap: piece.gap * stretch };
  });
}

interface Coat {
  paint: Fill;
  look: Pick<TextOptions, "color" | "outline">;
}

/** The letters and the lines around them, in the order that they are drawn. */
function coatsOf(style: Style, painter: Painter, viewport: Viewport): Coat[] {
  const { fill, stroke, line } = painter.looksOf(style, viewport);
  const order = orderOf(style);
  const both = sharedColors(fill, stroke, order);
  // What is not a color is cut out of something in that shape
  const colorOf = (paint: Fill) => ("color" in paint ? paint.color : "#fff");

  if (fill && both) {
    return [{ paint: fill, look: { color: both.fill, outline: { ...line, stroke: both.stroke } } }];
  }

  const coats: Record<string, Coat | undefined> = {
    fill: fill && { paint: fill, look: { color: colorOf(fill) } },
    stroke: stroke && {
      paint: stroke,
      look: { outline: { ...line, stroke: colorOf(stroke), hollow: true } },
    },
  };

  return order.flatMap(step => coats[step] ?? []);
}

const STANDARD = {
  sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
  serif: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
  mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
} as const;

/** The kinds of fonts that every PDF viewer has, by names that stand for them, or are like them */
const KINDS: Array<[RegExp, keyof typeof STANDARD]> = [
  [
    /^(?:sans-serif|system-ui|ui-sans-serif|helvetica|arial|verdana|segoe ui|-apple-system)/,
    "sans",
  ],
  [/^(?:serif|ui-serif|times|georgia)/, "serif"],
  [/^(?:monospace|ui-monospace|courier|consolas|menlo|monaco|sfmono)/, "mono"],
];

/** The fonts for a text. Each letter is written with the first one that has it. */
function fontsOf(style: Style, { usual, named }: FontMap): FontChoice[] {
  const weight = style.get("font-weight")?.toLowerCase() ?? "";
  const isBold = /^bold/.test(weight) || (Number(weight) >= 600 && Number(weight) <= 1000);
  const isItalic = style.choice("font-style", "italic", "oblique") !== undefined;
  const looks = [
    isBold && isItalic ? [" bold italic", " bold", " italic"] : [],
    isBold ? [" bold"] : [],
    isItalic ? [" italic"] : [],
    [""],
  ].flat();
  const given = new Map(
    Object.entries(named).map(([name, font]): [string, Fonts] => [name.trim().toLowerCase(), font]),
  );
  const fonts: FontChoice[] = [];
  const add = (font: Fonts | undefined): void => {
    fonts.push(
      // Without TypeScript, it can be anything. What writes the text looks at each of them
      ...(font === undefined ? [] : isList(font) ? font : [font]),
    );
  };

  for (const part of splitAt(style.get("font-family") ?? "", ",")) {
    const family = part.replace(/^["']|["']$/g, "").toLowerCase();
    const look = looks.find(look => given.has(family + look));

    add(look === undefined ? undefined : given.get(family + look));

    const kind = KINDS.find(([names]) => names.test(family))?.[1];

    if (kind && fonts.length === 0) {
      if (usual === undefined) {
        add(STANDARD[kind][(isBold ? 1 : 0) + (isItalic ? 2 : 0)]);
      }

      break;
    }
  }

  if (fonts.length === 0) {
    add(usual ?? STANDARD.sans[(isBold ? 1 : 0) + (isItalic ? 2 : 0)]);
  }

  // Others can have letters that these do not have
  add(usual);

  for (const font of given.values()) {
    add(font);
  }

  return [...new Set(fonts)];
}
