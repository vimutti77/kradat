/** Divides text into lines, and finds the place of every glyph. */

import { Font } from "../fonts/font";
import { type FontFeatures, isInvisible, type ShapedGlyph } from "../fonts/shaping";
import type { StandardFontName } from "../fonts/standard-14";
import type { PluginSet } from "../plugins/plugins";
import { PdfError } from "../syntax/errors";
import type { Color } from "./color";
import { breakLines, charactersOf } from "./line-break";

/** A font, or the name of one of the 14 standard fonts */
export type FontChoice = Font | StandardFontName;

export interface TextStyle {
  /**
   * The font. With several, each character is written with the first one that has it.
   * Defaults to Helvetica.
   */
  font?: FontChoice | readonly FontChoice[];
  /** In points. Defaults to 12 */
  size?: number;
  /** Defaults to black */
  color?: Color;
  underline?: boolean;
  strikethrough?: boolean;
  /** Space to add between letters, in points */
  letterSpacing?: number;
  /** How far to move the text up from its line, in points, for superscripts */
  rise?: number;
  /**
   * What fonts can do on demand, by its four letters, such as `{ tnum: true }` for digits of the
   * same width, or `{ liga: false }` for no ligatures
   */
  features?: FontFeatures;
}

/** A part of a text with a look of its own. What it leaves out is as for the whole text. */
export interface TextRun extends TextStyle {
  text: string;
}

export type TextContent = string | ReadonlyArray<string | TextRun>;

export interface TextOptions extends TextStyle {
  /** Where lines have to end. Without it, only line breaks in the text end them */
  width?: number;
  /** What does not fit into it is left out, and given back as `rest` */
  height?: number;
  /** What comes after so many lines is left out, and given back as `rest` */
  maxLines?: number;
  /**
   * Defaults to `left`. Without a `width`, the position of the text is what its lines are
   * aligned to: they end there for `right`, and have their middle there for `center`.
   */
  align?: "left" | "center" | "right" | "justify";
  /** From one line to the next, as a multiple of the size. Defaults to what the font asks for */
  lineHeight?: number;
  /** End the text with "…" if some of it is left out */
  ellipsis?: boolean;
  /**
   * What to do with characters that no font has: throw an error that lists them, or show the
   * box that fonts have for it. Defaults to `throw`.
   */
  missing?: "throw" | "box";
}

/** Glyphs next to each other with the same look. */
export interface TextFragment {
  readonly text: string;
  readonly font: Font;
  readonly style: ResolvedStyle;
  glyphs: readonly ShapedGlyph[];
  /** From the left end of the line */
  x: number;
  width: number;
}

export interface TextLine {
  readonly text: string;
  /** The left end, from that of the text */
  readonly x: number;
  /** The top, from that of the text */
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Where the letters stand, from the top of the text */
  readonly baseline: number;
  readonly fragments: readonly TextFragment[];
}

/** Text that is divided into lines, and ready to be drawn. */
export interface TextLayout {
  readonly width: number;
  readonly height: number;
  readonly lines: readonly TextLine[];
  /** What did not fit. Lay it out again for the next column or page */
  readonly rest: readonly TextRun[] | undefined;
}

export interface ResolvedStyle {
  fonts: readonly Font[];
  size: number;
  color: Color;
  underline: boolean;
  strikethrough: boolean;
  letterSpacing: number;
  rise: number;
  features: FontFeatures;
}

interface Run {
  text: string;
  /** Where it starts in the whole text */
  start: number;
  style: ResolvedStyle;
  /** What the caller gave for it */
  source: TextStyle;
}

/** What stays on one line */
interface Piece {
  start: number;
  end: number;
  fragments: TextFragment[];
  /** Without the spaces at the end */
  width: number;
  /** Width of the spaces at the end */
  space: number;
}

interface Line {
  start: number;
  end: number;
  fragments: TextFragment[];
  width: number;
  /** Whether the text goes on in the next line without a line break in between */
  isWrapped: boolean;
}

const LINE_BREAK = /\r\n?|\n|\u2028|\u2029/g;
const SOFT_HYPHEN = "\u00ad";

/** Rounding must not break lines that are exactly as wide as they may be */
const TOLERANCE = 1e-6;

const NO_LIGATURES: FontFeatures = { liga: false, clig: false, calt: false };

const toFont = (font: FontChoice): Font => (font instanceof Font ? font : Font.standard(font));

function resolveStyle(style: TextStyle, base: TextStyle): ResolvedStyle {
  const get = <K extends keyof TextStyle>(key: K): TextStyle[K] => style[key] ?? base[key];
  const font = get("font") ?? "Helvetica";
  const fonts = (font instanceof Font || typeof font === "string" ? [font] : font).map(toFont);
  const size = get("size") ?? 12;
  const letterSpacing = get("letterSpacing") ?? 0;

  if (!(size > 0)) {
    throw new PdfError("invalid-use", `The size of text has to be more than 0, not ${size}`);
  }

  if (fonts.length === 0) {
    throw new PdfError("invalid-use", "The list of fonts is empty");
  }

  return {
    fonts,
    size,
    color: get("color") ?? "#000",
    underline: get("underline") ?? false,
    strikethrough: get("strikethrough") ?? false,
    letterSpacing,
    rise: get("rise") ?? 0,
    // Letters that are joined would stay close together
    features: { ...(letterSpacing !== 0 && NO_LIGATURES), ...get("features") },
  };
}

/** Lay out text. Throws `missing-glyph` if the fonts do not have all characters. */
export function layoutText(
  content: TextContent,
  options: TextOptions = {},
  plugins?: PluginSet,
): TextLayout {
  return new Layout(content, options, plugins).result();
}

class Layout {
  private readonly runs: Run[] = [];
  private readonly text: string;
  private readonly missing = new Set<string>();
  private readonly cache = new Map<ResolvedStyle, Map<string, TextFragment[]>>();

  constructor(
    content: TextContent,
    private readonly options: TextOptions,
    private readonly plugins: PluginSet | undefined,
  ) {
    const base = resolveStyle({}, options);
    let text = "";

    for (const item of typeof content === "string" ? [content] : content) {
      const { text: source, ...style } = typeof item === "string" ? { text: item } : item;
      // Fonts have a glyph for "é", but seldom for the accent alone
      const run = source.normalize("NFC").replace(LINE_BREAK, "\n").replaceAll("\t", "    ");

      if (run) {
        this.runs.push({
          text: run,
          start: text.length,
          style: typeof item === "string" ? base : resolveStyle(style, options),
          source: style,
        });
        text += run;
      }
    }

    this.text = text;
  }

  result(): TextLayout {
    const { options } = this;
    const { width, height = Infinity, maxLines = Infinity } = options;

    if (width !== undefined && !(width > 0)) {
      throw new PdfError("invalid-use", `The width of text has to be more than 0, not ${width}`);
    }

    const all = this.breakIntoLines();
    const lines: TextLine[] = [];
    let y = 0;
    let end: number | undefined;

    for (const [index, line] of all.entries()) {
      const measures = this.measure(line);
      const isLast = lines.length + 1 >= maxLines;

      if (lines.length >= maxLines || y + measures.height > height + TOLERANCE) {
        break;
      }

      // Whether the next line has a place, decides where the dots go
      const next = all.at(index + 1);
      const isCut =
        next !== undefined &&
        (isLast || y + measures.height + this.measure(next).height > height + TOLERANCE);
      const shown = isCut && options.ellipsis ? this.addEllipsis(line) : line;

      end = isCut ? (shown === line ? next.start : shown.end) : undefined;

      lines.push({
        ...this.place(shown),
        y,
        height: measures.height,
        baseline: y + measures.ascent,
      });
      y += measures.height;
    }

    this.reportMissing();

    const rest = lines.length < all.length ? this.contentFrom(end ?? all[0].start) : undefined;

    return {
      width: width ?? Math.max(0, ...lines.map(line => line.width)),
      height: y,
      lines,
      rest,
    };
  }

  private breakIntoLines(): Line[] {
    const lines: Line[] = [];
    let start = 0;

    for (const paragraph of this.text.split("\n")) {
      lines.push(...this.breakParagraph(start, start + paragraph.length));
      start += paragraph.length + 1;
    }

    return lines;
  }

  private breakParagraph(start: number, end: number): Line[] {
    const { width = Infinity } = this.options;

    if (width === Infinity) {
      const { fragments, width } = this.piece(start, end);

      return [{ start, end, fragments, width, isWrapped: false }];
    }

    const lines: Line[] = [];
    let line: Line = { start, end: start, fragments: [], width: 0, isWrapped: true };
    /** Spaces at the end of the line so far. They count only if something follows */
    let space = 0;

    const finish = (at: number) => {
      lines.push(line);
      line = { start: at, end: at, fragments: [], width: 0, isWrapped: true };
      space = 0;
    };

    const add = (piece: Piece) => {
      line.fragments.push(...piece.fragments);
      line.width += space + piece.width;
      line.end = piece.end;
      space = piece.space;
    };

    const fits = (piece: Piece) => line.width + space + piece.width <= width + TOLERANCE;

    let at = start;

    for (const text of breakLines(this.text.slice(start, end), this.plugins)) {
      const piece = this.piece(at, at + text.length);

      if (line.fragments.length > 0 && !fits(piece)) {
        this.addHyphen(line);
        finish(at);
      }

      if (fits(piece)) {
        add(piece);
      } else {
        // Too long for any line: it has to be broken somewhere
        for (const char of charactersOf(text)) {
          const part = this.piece(at, at + char.length);

          if (line.fragments.length > 0 && !fits(part)) {
            finish(at);
          }

          add(part);
          at += char.length;
        }

        continue;
      }

      at += text.length;
    }

    line.end = end;
    line.isWrapped = false;
    lines.push(line);

    return lines;
  }

  /** The text of a line that ends in the middle of a word shows a hyphen there. */
  private addHyphen(line: Line): void {
    if (this.text[line.end - 1] === SOFT_HYPHEN) {
      const [hyphen] = this.shape("-", this.runAt(line.end - 1).style);

      // The text has the character already
      hyphen.glyphs = hyphen.glyphs.map(glyph => ({ ...glyph, text: SOFT_HYPHEN }));
      line.fragments.push({ ...hyphen, text: "" });
      line.width += hyphen.width;
    }
  }

  private runAt(index: number): Run {
    // An empty text has no runs, but still the height of a line
    return (
      this.runs.findLast(run => run.start <= index) ?? {
        text: "",
        start: 0,
        style: resolveStyle({}, this.options),
        source: {},
      }
    );
  }

  /** The glyphs for a part of the text. */
  private piece(start: number, end: number): Piece {
    const fragments = this.runs
      .filter(run => run.start < end && run.start + run.text.length > start)
      .flatMap(run =>
        this.shape(run.text.slice(Math.max(start - run.start, 0), end - run.start), run.style),
      );
    const total = fragments.reduce((sum, fragment) => sum + fragment.width, 0);
    let space = 0;

    for (const { glyphs, style } of fragments.toReversed()) {
      const last = glyphs.findLastIndex(({ text }) => !isSpace(text));

      for (const glyph of glyphs.slice(last + 1)) {
        space += widthOf(glyph, style);
      }

      if (last >= 0) {
        break;
      }
    }

    return { start, end, fragments, width: total - space, space };
  }

  private shape(text: string, style: ResolvedStyle): TextFragment[] {
    let known = this.cache.get(style);

    if (!known) {
      known = new Map();
      this.cache.set(style, known);
    }

    let fragments = known.get(text);

    if (!fragments) {
      fragments = this.divideByFont(text, style).map(([part, font]) => {
        const glyphs = spread(this.glyphsOf(part, font, style), style);

        return {
          text: part,
          font,
          style,
          glyphs,
          x: 0,
          width: glyphs.reduce((sum, glyph) => sum + widthOf(glyph, style), 0),
        };
      });
      known.set(text, fragments);
    }

    // Every line has places of its own for them
    return fragments.map(fragment => ({ ...fragment }));
  }

  /** The parts of the text with the font for each: the first one that has all of a character. */
  private divideByFont(text: string, { fonts }: ResolvedStyle): Array<[text: string, font: Font]> {
    const [first] = fonts;

    if (fonts.length === 1 || first.supports(text)) {
      return [[text, first]];
    }

    const parts: Array<[string, Font]> = [];

    for (const char of charactersOf(text)) {
      const last = parts.at(-1);
      const font =
        // Spaces do not change the font
        (last && isSpace(char) && last[1].supports(char) ? last[1] : undefined) ??
        fonts.find(font => font.supports(char)) ??
        first;

      if (last?.[1] === font) {
        last[0] += char;
      } else {
        parts.push([char, font]);
      }
    }

    return parts;
  }

  private glyphsOf(text: string, font: Font, { features }: ResolvedStyle): ShapedGlyph[] {
    const runs = this.plugins?.shaperRuns(text, font.bytes) ?? [{ text, owner: undefined }];
    const glyphs = runs.flatMap(run => (run.owner?.shaper ?? font).shape(run.text, features));

    for (const { glyph, text } of glyphs) {
      if (glyph === 0) {
        for (const char of text) {
          if (!isInvisible(char)) {
            this.missing.add(char);
          }
        }
      }
    }

    return glyphs;
  }

  private reportMissing(): void {
    if (this.missing.size === 0 || this.options.missing === "box") {
      return;
    }

    const names = [
      ...new Set(this.runs.flatMap(({ style }) => style.fonts.map(({ name }) => name))),
    ];
    const chars = Array.from(
      this.missing,
      char => `${char} (U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`,
    );

    throw new PdfError(
      "missing-glyph",
      `${names.join(", ")} ${names.length > 1 ? "have" : "has"} no glyph for ${chars.join(", ")}. ` +
        "Add a font with them, as in font: [first, second]",
    );
  }

  /** How high a line is, and how much of that is above the baseline. */
  private measure({ start, fragments }: Line): { ascent: number; height: number } {
    const { lineHeight } = this.options;
    const fallback = this.runAt(start);
    const items = fragments.length
      ? fragments
      : [{ font: fallback.style.fonts[0], style: fallback.style }];
    let [above, below] = [0, 0];

    for (const { font, style } of items) {
      // With a fixed height, other fonts for some letters must not move the line
      const { ascent, descent, lineGap } = (lineHeight === undefined ? font : style.fonts[0])
        .metrics;
      const scale = style.size / 1000;
      const content = (ascent - descent) * scale;
      const total = lineHeight === undefined ? content + lineGap * scale : lineHeight * style.size;
      // Space is added above and below, half of it each
      const extra = (total - content) / 2;

      above = Math.max(above, ascent * scale + extra + style.rise);
      below = Math.max(below, -descent * scale + extra - style.rise);
    }

    return { ascent: above, height: above + below };
  }

  /** Put the parts of a line next to each other. */
  private place(line: Line): Pick<TextLine, "x" | "width" | "text" | "fragments"> {
    const { width, align = "left" } = this.options;
    const spaces =
      align === "justify" && line.isWrapped && width !== undefined ? this.countSpaces(line) : 0;
    const stretch = spaces ? (width! - line.width) / spaces : 0;
    const lineWidth = spaces ? width! : line.width;
    const fragments: TextFragment[] = [];
    let x = 0;
    let left = spaces;

    for (const fragment of line.fragments) {
      const glyphs = stretch
        ? fragment.glyphs.map(glyph =>
            isSpace(glyph.text) && left-- > 0
              ? { ...glyph, advance: glyph.advance + (stretch * 1000) / fragment.style.size }
              : glyph,
          )
        : fragment.glyphs;
      const fragmentWidth = stretch
        ? glyphs.reduce((sum, glyph) => sum + widthOf(glyph, fragment.style), 0)
        : fragment.width;

      const last = fragments.at(-1);

      // The words of a line with the same look belong together
      if (last?.font === fragment.font && last.style === fragment.style) {
        fragments[fragments.length - 1] = {
          ...last,
          text: last.text + fragment.text,
          glyphs: [...last.glyphs, ...glyphs],
          width: last.width + fragmentWidth,
        };
      } else {
        fragments.push({ ...fragment, glyphs, x, width: fragmentWidth });
      }

      x += fragmentWidth;
    }

    const free = (width ?? 0) - lineWidth;

    return {
      x: align === "right" ? free : align === "center" ? free / 2 : 0,
      width: lineWidth,
      text: fragments.map(({ text }) => text).join(""),
      fragments,
    };
  }

  /** How many spaces are in the line, without those at its end. */
  private countSpaces(line: Line): number {
    const glyphs = line.fragments.flatMap(fragment => fragment.glyphs);
    const last = glyphs.findLastIndex(({ text }) => !isSpace(text));

    return glyphs.slice(0, last).filter(({ text }) => isSpace(text)).length;
  }

  /** The line with dots at the end, and as much of its text as fits before them. */
  private addEllipsis(line: Line): Line {
    const { width = Infinity } = this.options;
    const { style } = this.runAt(Math.max(line.end - 1, line.start));
    const dots = this.shape("…", style);
    const dotsWidth = dots.reduce((sum, dot) => sum + dot.width, 0);
    const chars = charactersOf(this.text.slice(line.start, line.end).trimEnd());

    for (;;) {
      const end = line.start + chars.join("").trimEnd().length;
      const piece = this.piece(line.start, end);

      if (chars.length === 0 || piece.width + dotsWidth <= width + TOLERANCE) {
        return {
          start: line.start,
          end,
          fragments: [...piece.fragments, ...dots],
          width: piece.width + dotsWidth,
          isWrapped: false,
        };
      }

      chars.pop();
    }
  }

  /** The text from a place on, with its looks. */
  private contentFrom(start: number): TextRun[] {
    return this.runs
      .filter(run => run.start + run.text.length > start)
      .map(run => ({ ...run.source, text: run.text.slice(Math.max(start - run.start, 0)) }));
  }
}

const isSpace = (text: string): boolean => /^[ \u1680\u2000-\u200a\u205f\u3000]+$/.test(text);

const widthOf = ({ advance }: ShapedGlyph, { size }: ResolvedStyle): number =>
  (advance * size) / 1000;

/** Add space behind each letter. The signs on top of a letter come before it. */
function spread(glyphs: ShapedGlyph[], { size, letterSpacing }: ResolvedStyle): ShapedGlyph[] {
  return letterSpacing === 0
    ? glyphs
    : glyphs.map((glyph, i) =>
        glyphs[i + 1]?.advance === 0
          ? glyph
          : { ...glyph, advance: glyph.advance + (letterSpacing * 1000) / size },
      );
}
