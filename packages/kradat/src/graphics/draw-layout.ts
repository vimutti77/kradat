/** Writes text that is laid out (ISO 32000-1, 9.4). */

import type { LinkTarget } from "../annotations/target";
import { directionOf, hasLettersToLeft, mirrorOf } from "../fonts/bidi";
import { isInvisible, type ShapedGlyph } from "../fonts/shaping";
import { type PdfArray, PdfDict, PdfName, type PdfRef, PdfString } from "../syntax/values";
import type { Canvas, DrawingTarget } from "./canvas";
import type { Color } from "./color";
import type { ContentWriter, Resources } from "./content";
import { type Gradient, isGradient, PlacedGradient } from "./gradient";
import { type Box, boxAround, type Point } from "./matrix";
import { addGroup, contentToCanvas, newTarget } from "./paint";
import { fadeAs, setColor, setStroke } from "./stroke";
import type { ResolvedStyle, TextFragment, TextLayout, TextLine, TextStyle } from "./text-layout";

/** Below the letters and thick enough for all fonts, as parts of the size */
const UNDERLINE = { y: 0.1, height: 0.06 };
/** Through the middle of small letters */
const STRIKETHROUGH = { y: -0.28, height: 0.06 };

/** The gradients of a text, where they are. Those without colors are undefined */
export type TextGradients = Map<Gradient, PlacedGradient | undefined>;

/** What letters are drawn with */
interface TextInk {
  /** The gradient that all of the letter fades as */
  fade?: PlacedGradient;
  fill: Color | PlacedGradient;
  /** For the line around them */
  stroke: Color | PlacedGradient;
}

// Without colors, a text can still be read
const placedOf = (color: Color | Gradient | undefined, gradients: TextGradients) =>
  (color && isGradient(color) ? gradients.get(color) : color) ?? "#000";

function inkOf(
  { context }: Canvas,
  { color, outline }: ResolvedStyle,
  gradients: TextGradients,
): TextInk {
  const [fill, stroke] = [color, outline?.stroke].map(item => placedOf(item, gradients));

  if (!outline || outline.hollow) {
    // Only one of them is there, so nothing else fades. MuPDF cannot draw letters with a pattern that does
    const only = outline ? stroke : fill;

    if (only instanceof PlacedGradient && only.mask) {
      return { fade: only, fill: only.opaque, stroke: only.opaque };
    }
  } else if (stroke instanceof PlacedGradient && !(fill instanceof PlacedGradient)) {
    // Chrome draws a line with a gradient below the letter, but not if that has one as well
    const same = context.gradients.place(
      { linear: [fill, fill] },
      { x: 0, y: 0, width: 1, height: 1 },
    );

    return { fill: same ?? fill, stroke };
  }

  return { fill, stroke };
}

/**
 * What each gradient of a text goes over: all parts that have it together. Their height is that of
 * the letters, and not of the line, because others in it can be much larger. Undefined for none.
 */
export function gradientBoxes(
  layout: TextLayout,
  x: number,
  y: number,
): Map<Gradient, Box> | undefined {
  let corners: Map<Gradient, Point[]> | undefined;

  for (const line of layout.lines) {
    for (const { style, font, x: left, width } of line.fragments) {
      const { color, outline, fontSize: size, rise } = style;

      // Most texts have none, so this has to be quick
      if (!isGradient(color) && !outline?.stroke) {
        continue;
      }

      for (const [gradient, reach] of [
        [color, 0],
        [outline?.stroke, (outline?.strokeWidth ?? 1) / 2],
      ] as const) {
        if (gradient && isGradient(gradient)) {
          corners ??= new Map();

          const known = corners.get(gradient) ?? [];
          const { ascent, descent } = font.metrics;
          const [start, bottom] = [x + line.x + left, y + line.baseline - rise];

          corners.set(gradient, known);
          known.push(
            { x: start - reach, y: bottom - (ascent * size) / 1000 - reach },
            { x: start + width + reach, y: bottom - (descent * size) / 1000 + reach },
          );
        }
      }
    }
  }

  return (
    corners && new Map(Array.from(corners, ([gradient, points]) => [gradient, boxAround(points)]))
  );
}

/** Draws text with its top left corner at a position, with y going down. */
export function drawLayout(
  canvas: Canvas,
  target: DrawingTarget,
  layout: TextLayout,
  x: number,
  y: number,
  gradients: TextGradients,
): void {
  const { out, resources } = target;
  let writer: TextWriter | undefined;
  let outline: TextStyle["outline"];
  let fade: PlacedGradient | undefined;
  /** Letters that fade are a drawing of their own. Chrome would let each of them fade twice */
  let inside = target;
  const end = (): void => {
    if (writer) {
      inside.out.op("ET");
    }

    if (outline) {
      inside.out.op("Q");
    }

    if (fade) {
      const group = addGroup(canvas, inside, target.matrix.andThen(contentToCanvas(canvas)));

      out.op("Do", `/${resources.nameOf("XObject", group)}`).op("Q");
    }
  };

  for (const line of layout.lines) {
    const isTurned = hasLettersToLeft(line.text);

    for (const fragment of line.fragments) {
      const ink = inkOf(canvas, fragment.style, gradients);

      canvas.context.tellColors(fragment);

      if (!writer || fragment.style.outline !== outline || ink.fade !== fade) {
        writer?.endRise();
        end();
        outline = fragment.style.outline;
        fade = ink.fade;

        inside = fade ? newTarget() : target;

        if (fade) {
          out.op("q");
          fadeAs(canvas, target, fade);
        }

        if (outline) {
          inside.out.op("q");
          setStroke(canvas, inside, outline, ink.stroke);
          // Only the line, or the letters with it (table 106)
          inside.out.op("Tr", outline.hollow ? 1 : 2);
        }

        inside.out.op("BT");
        writer = new TextWriter(canvas, inside);
      }

      const place = { x: x + line.x + fragment.x, y: y + line.baseline };

      writer.show(isTurned ? fragment : asSeen(fragment), ink.fill, place);
    }
  }

  end();

  for (const line of layout.lines) {
    for (const { style, width, x: left } of line.fragments) {
      for (const { y: offset, height } of [
        ...(style.underline ? [UNDERLINE] : []),
        ...(style.strikethrough ? [STRIKETHROUGH] : []),
      ]) {
        setColor(canvas, target, placedOf(style.color, gradients), "fill");
        out
          .op(
            "re",
            x + line.x + left,
            y + line.baseline - style.rise + offset * style.fontSize,
            width,
            height * style.fontSize,
          )
          .op("f");
      }
    }
  }
}

/** A part of a line that leads somewhere */
export interface TextLink {
  box: Box;
  text: string;
  link: LinkTarget;
}

/** Whether two parts of a text lead to the same place, or both to none. */
function isSameLink(a: LinkTarget | undefined, b: LinkTarget | undefined): boolean {
  if (a === b || !a || !b) {
    return a === b;
  }

  const [first, second] = [new Map(Object.entries(a)), new Map(Object.entries(b))];

  return [...first.keys(), ...second.keys()].every(key => first.get(key) === second.get(key));
}

/** The fragments of a line in the order for reading */
const inOrder = ({ text, fragments }: TextLine): readonly TextFragment[] =>
  directionOf(text) === "rtl" ? fragments.toReversed() : fragments;

/** The parts of a text with the same link, or with none, in the order for reading. */
export function partsOf(layout: TextLayout): Array<{ link?: LinkTarget; layout: TextLayout }> {
  const parts: Array<{ link?: LinkTarget; lines: Map<TextLine, TextFragment[]> }> = [];

  for (const line of layout.lines) {
    for (const fragment of inOrder(line)) {
      const { link } = fragment.style;
      let part = parts.at(-1);

      // The space at the end of a line has no link, but the link can go on after it
      if (!part || !(isSameLink(part.link, link) || fragment.text.trim() === "")) {
        part = { link, lines: new Map() };
        parts.push(part);
      }

      const fragments = part.lines.get(line);

      if (fragments) {
        fragments.push(fragment);
      } else {
        part.lines.set(line, [fragment]);
      }
    }
  }

  return parts.map(({ link, lines }) => ({
    link,
    layout: {
      ...layout,
      lines: Array.from(lines, ([line, fragments]) => ({
        ...line,
        fragments: fragments.sort((a, b) => a.x - b.x),
      })),
    },
  }));
}

/**
 * The parts of a text that lead somewhere, with a box for each line. One area for several lines would
 * be easier, but some viewers take all of the box around it.
 */
export function linksOf(layout: TextLayout, x: number, y: number): TextLink[] {
  const links: TextLink[] = [];

  for (const line of layout.lines) {
    // Most texts have none, so this has to be quick
    if (!line.fragments.some(({ style }) => style.link)) {
      continue;
    }

    let last: TextLink | undefined;

    for (const { style, text, x: left, width } of inOrder(line)) {
      if (!style.link || width <= 0) {
        last = undefined;
        continue;
      }

      const start = x + line.x + left;

      if (last && isSameLink(last.link, style.link)) {
        // A part of it has another font or color
        const { box } = last;
        const end = Math.max(box.x + box.width, start + width);

        box.x = Math.min(box.x, start);
        box.width = end - box.x;
        last.text += text;
      } else {
        const box = { x: start, y: y + line.y, width, height: line.height };

        last = { box, text, link: style.link };
        links.push(last);
      }
    }
  }

  return links;
}

/** Divide glyphs into words, with the spaces behind them. */
function wordsOf(glyphs: readonly ShapedGlyph[]): ShapedGlyph[][] {
  const words: ShapedGlyph[][] = [];
  let wasSpace = true;

  for (const glyph of glyphs) {
    const isSpace = glyph.text === " ";

    if (words.length > 0 && (isSpace || !wasSpace)) {
      words[words.length - 1].push(glyph);
    } else {
      words.push([glyph]);
    }

    wasSpace = isSpace;
  }

  return words;
}

/** Programs take a larger step to the right for a space between words */
const SPACE = 50;

/**
 * Whether programs would not find the text of a word by looking at its glyphs: if there are
 * several glyphs for one character, or signs that are above or far from where the text goes on.
 * Chrome sorts such signs by their position, and gives them to the next letter or word. The people of
 * a family in one picture can be in any order too.
 */
const needsText = (word: readonly ShapedGlyph[]): boolean =>
  word.some(
    ({ text, x = 0, y = 0 }) => text === "" || text.endsWith("\u200d") || y !== 0 || x < -SPACE,
  );

/**
 * A part of a line without letters that go to the left, such as "(12)" in Hebrew text. Programs
 * read such a line from the left, so its brackets have to be what they look like there.
 */
function asSeen(fragment: TextFragment): TextFragment {
  const { font, glyphs, direction } = fragment;

  if (direction === "ltr") {
    return fragment;
  }

  return {
    ...fragment,
    glyphs: glyphs.map(glyph => {
      const other = mirrorOf(glyph.text.codePointAt(0) ?? 0);

      return other !== undefined && font.file.glyphOf(other) === glyph.glyph
        ? { ...glyph, text: String.fromCodePoint(other) }
        : glyph;
    }),
  };
}

class TextWriter {
  private readonly out: ContentWriter;
  private readonly resources: Resources;
  private font: PdfRef | undefined;
  private size = 0;
  private color: unknown;
  private rise = 0;

  /** What the next operator shows: strings, and numbers that move what comes next to the left */
  private parts: PdfArray = [];
  private codes: number[] = [];
  private codeSize: 1 | 2 = 1;
  /** Where a viewer is, and where the text should be, in thousandths of the size */
  private pen = 0;
  private place = 0;

  constructor(
    private readonly canvas: Canvas,
    private readonly target: DrawingTarget,
  ) {
    this.out = target.out;
    this.resources = target.resources;
  }

  /** @param fill What to draw the letters with */
  show(
    { glyphs, font, style, direction }: TextFragment,
    fill: TextInk["fill"],
    { x, y }: Point,
  ): void {
    const { out } = this;
    const documentFont = this.canvas.context.fonts.get(font);

    if (style.color !== this.color) {
      setColor(this.canvas, this.target, fill, "fill");
      this.color = style.color;
    }

    // Letters stand upright only if y goes up
    out.op("Tm", 1, 0, 0, -1, x, y);
    this.codeSize = documentFont.codeSize;
    this.pen = 0;
    this.place = 0;

    const showGlyph = ({ glyph, text, advance, x = 0, y: up = 0 }: ShapedGlyph) => {
      const { ref, code, width = font.file.width(glyph) } = documentFont.encode(glyph, text);
      // Programs that go by the places would find it behind the next letter
      const right = advance === 0 && isInvisible(text) ? x - width / 2 : x;

      this.use(ref, style.fontSize, style.rise + (up * style.fontSize) / 1000);

      // Smaller differences than this cannot be seen, and do not add up
      const back = Math.round(this.pen - this.place - right);

      if (back !== 0) {
        this.flushCodes();
        this.parts.push(back);
        this.pen -= back;
      }

      this.codes.push(code);
      this.pen += width;
      this.place += advance;
    };

    for (const word of wordsOf(glyphs)) {
      // From right to left, programs find the order of the letters themselves, by where they are.
      // They would not turn around what is given to them as the text of a whole word
      const isComplex = direction === "ltr" && needsText(word);

      if (isComplex) {
        // Say it once for all of the word (14.9.4)
        const text = word.map(glyph => glyph.text).join("");

        this.flush();
        out.value(PdfName.of("Span"));
        out.value(new PdfDict({ ActualText: PdfString.ofText(text) })).op("BDC");
        word.forEach(showGlyph);
        this.flush();
        out.op("EMC");
      } else {
        word.forEach(showGlyph);
      }
    }

    this.flush();
  }

  /** Before another one goes on. What is set here stays beyond the end of the text object (table 104) */
  endRise(): void {
    if (this.rise !== 0) {
      this.out.op("Ts", 0);
      this.rise = 0;
    }
  }

  private use(font: PdfRef, size: number, rise: number): void {
    if (font !== this.font || size !== this.size) {
      this.flush();
      this.out.op("Tf", `/${this.resources.nameOf("Font", font)}`, size);
      this.font = font;
      this.size = size;
    }

    if (rise !== this.rise) {
      this.flush();
      this.out.op("Ts", rise);
      this.rise = rise;
    }
  }

  private flushCodes(): void {
    const { codes, codeSize } = this;

    if (codes.length > 0) {
      const bytes = new Uint8Array(codes.length * codeSize);
      let at = 0;

      for (const code of codes) {
        if (codeSize === 2) {
          bytes[at++] = code >> 8;
        }

        bytes[at++] = code;
      }

      this.parts.push(new PdfString(bytes, codeSize === 2));
      this.codes = [];
    }
  }

  private flush(): void {
    this.flushCodes();

    const { parts, out } = this;

    if (parts.length === 1 && parts[0] instanceof PdfString) {
      out.value(parts[0]).op("Tj");
    } else if (parts.length > 0) {
      out.value(parts).op("TJ");
    }

    this.parts = [];
  }
}
