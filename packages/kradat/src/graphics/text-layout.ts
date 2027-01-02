/** Divides text into lines, and finds the place of every glyph. */

import type { LinkTarget } from "../annotations/target";
import { directionOf, levelsOf, type TextDirection, visualOrder } from "../fonts/bidi";
import { findMissingLetters, type Font, fontsFrom, getStandardFont } from "../fonts/font";
import {
  type FontFeatures,
  isInvisible,
  NEEDS_PLUGIN,
  type ShapedGlyph,
  shapeSimply,
  type TextAround,
  type TextShaper,
} from "../fonts/shaping";
import type { StandardFontName } from "../fonts/standard-14";
import { type PluginSet, splitByScript } from "../plugins/plugins";
import {
  isDevelopment,
  type PdfError,
  type Reporter,
  reportValue,
  whatIs,
  wordOf,
  type Words,
} from "../syntax/errors";
import { optionsOf, writtenAs } from "../syntax/options";
import type { StrokeOptions } from "./canvas";
import type { Color } from "./color";
import { type Gradient, isGradient } from "./gradient";
import { breakLinesInParts, charactersOf } from "./line-break";
import { MissingLetters } from "./missing-text";
import { alignOf, linkStyleOf, textNumberOf, textStyleOf } from "./values";

/** A font, or the name of one of the 14 standard fonts */
export type FontChoice = Font | StandardFontName;

export interface TextStyle {
  /**
   * The font. If you pass several fonts, Kradat writes each character with the first font that has
   * it. Defaults to Helvetica.
   */
  font?: FontChoice | readonly FontChoice[];
  /** The font size in points. Defaults to 12 */
  fontSize?: number;
  /** Defaults to black. A gradient goes over all of the text, or over the part that has it */
  color?: Color | Gradient;
  /** Whether to draw a line under the text. Defaults to false, and to true for links */
  underline?: boolean;
  /** Whether to draw a line through the text. Defaults to false */
  strikethrough?: boolean;
  /**
   * A line around the letters, with the same options as for shapes. Half of its width is inside the
   * letters. With `hollow`, only this line is drawn. Without `outline`, there is none
   */
  outline?: StrokeOptions & { hollow?: boolean };
  /** The space to add between letters, in points. Defaults to 0 */
  letterSpacing?: number;
  /**
   * How far to move the text up from its baseline, in points, for example for superscripts.
   * Defaults to 0
   */
  rise?: number;
  /**
   * The OpenType features to turn on or off, by their four letters, such as `{ tnum: true }` for
   * digits of the same width, or `{ liga: false }` for no ligatures. Without it, the font uses its
   * default features, such as ligatures
   */
  features?: FontFeatures;
  /**
   * Makes the text a link to `{ url }`, or to a place in the document, such as `{ page }`. The text
   * is then blue and underlined, unless you set another look here or in `linkStyle`. Without it,
   * the text is not a link
   */
  link?: LinkTarget;
}

/**
 * The look of links: `auto` for blue and underlined, `false` for the look of other text, or your
 * own look. `{ color: "#c00" }` has no underline. The settings of a text, or of a part of it, take
 * precedence.
 */
export type TextLinkStyle = "auto" | false | Omit<TextStyle, "link">;

/** A part of a text with its own look. Settings that you leave out come from the whole text. */
export interface TextRun extends TextStyle {
  /** The text of this part */
  text: string;
}

/** A text, or a list with parts that look different */
export type TextContent = string | ReadonlyArray<string | TextRun>;

export interface TextOptions extends TextStyle {
  /** The width at which lines break. Without it, lines only break at line breaks in the text */
  width?: number;
  /**
   * The space for the text. The part that does not fit comes back as `rest`. Without it, all lines
   * are drawn
   */
  height?: number;
  /**
   * The maximum number of lines. The text after them comes back as `rest`. Without it, there is no
   * limit
   */
  maxLines?: number;
  /**
   * Defaults to `left`, or to `right` for text from right to left that has a `width`. Without
   * a `width`, the position of the text is what its lines are aligned to: they end there for
   * `right`, and have their middle there for `center`.
   */
  align?: "left" | "center" | "right" | "justify";
  /**
   * Whether the text runs from left to right, or from right to left. By default, the first letter
   * of each paragraph decides. Words in other languages keep their own direction.
   */
  direction?: TextDirection;
  /**
   * The distance between lines, as a multiple of the font size. Defaults to the line height of the
   * font
   */
  lineHeight?: number;
  /** Whether to end the text with "…" if it does not fit. Defaults to false */
  ellipsis?: boolean;
  /** The look of the parts with a `link`. Defaults to the `linkStyle` of the document */
  linkStyle?: TextLinkStyle;
}

/** What is the same for all texts of a document */
export interface TextContext extends Partial<Reporter> {
  readonly plugins?: PluginSet;
  /** Whether letters that cannot be written as they should be are an error here, or when drawn */
  readonly stopsAtMissing?: boolean;
  readonly linkStyle?: TextLinkStyle | undefined;
}

/** Glyphs next to each other that have the same look */
export interface TextFragment {
  /** The text of this fragment */
  readonly text: string;
  /** The font that has these letters */
  readonly font: Font;
  /** The look, including the defaults of all options */
  readonly style: Readonly<ResolvedStyle>;
  readonly direction: TextDirection;
  /** The glyphs in the order that they are drawn, which is always from left to right */
  readonly glyphs: readonly ShapedGlyph[];
  /** The distance from the left end of the line */
  readonly x: number;
  /** The width in points */
  readonly width: number;
}

/** A line of a text */
export interface TextLine {
  /** The text in this line */
  readonly text: string;
  /** The left end of the line, from the left edge of the text */
  readonly x: number;
  /** The top of the line, from the top of the text */
  readonly y: number;
  /** The width in points */
  readonly width: number;
  /** The height in points, including the space between lines */
  readonly height: number;
  /** The baseline, from the top of the text */
  readonly baseline: number;
  /** The parts of the line with the same look, from left to right */
  readonly fragments: readonly TextFragment[];
}

/** A text that is split into lines, and ready to be drawn */
export interface TextLayout {
  /** The `width` of the options in points, or the width of the longest line */
  readonly width: number;
  /** The height of all lines together, in points */
  readonly height: number;
  /** The lines, from top to bottom */
  readonly lines: readonly TextLine[];
  /** The text that did not fit. Lay it out again for the next column or page */
  readonly rest: readonly TextRun[] | undefined;
  /** @internal To tell about it when the text is drawn */
  readonly missing: readonly PdfError[];
}

export interface ResolvedStyle {
  /** The fonts of the text. Kradat writes each character with the first font that has it */
  font: readonly Font[];
  fontSize: number;
  /** A gradient is the same object for everything that it goes over together */
  color: Color | Gradient;
  underline: boolean;
  strikethrough: boolean;
  outline: TextStyle["outline"];
  letterSpacing: number;
  rise: number;
  features: FontFeatures;
  link?: LinkTarget;
}

/** What a part of the text looks like */
interface Look {
  style: ResolvedStyle;
  /** What the caller gave for it */
  source: TextStyle;
}

/** A part of the text. */
class Run {
  private known: Look | undefined;

  constructor(
    readonly text: string,
    /** Where it starts in the whole text */
    readonly start: number,
    /** What the caller gave for it, as it is */
    private readonly given: TextStyle,
    private readonly read: (given: TextStyle) => Look,
  ) {}

  /** This is only found out when something needs it. Most of a long text comes on later pages */
  get look(): Look {
    return (this.known ??= this.read(this.given));
  }

  /** Find out now how it looks. */
  check(): void {
    this.known ??= this.read(this.given);
  }

  /** What is left of it from a place in the whole text on. */
  from(at: number): TextRun {
    const text = this.text.slice(Math.max(at - this.start, 0));

    return { ...(this.known?.source ?? this.given), text };
  }
}

interface Paragraph {
  start: number;
  end: number;
  direction: TextDirection;
  /** How deep each character is in text of the other direction. Undefined if all is `ltr` */
  levels: Uint8Array | undefined;
  /** Whether it has letters that change their look with those next to them */
  hasJoined: boolean;
}

/** A fragment in the order of the text */
interface Part extends Omit<TextFragment, "glyphs" | "x" | "width"> {
  glyphs: readonly ShapedGlyph[];
  x: number;
  width: number;
  /** Odd for text from right to left */
  level: number;
}

/** Parts of a text next to each other */
interface Shaped {
  /** Texts have the same words again and again, so several lines can have these. Do not change them */
  readonly fragments: readonly Part[];
  /** Without the spaces at the end */
  readonly width: number;
  /** Width of the spaces at the end */
  readonly space: number;
}

/** What stays on one line */
interface Piece extends Shaped {
  start: number;
  end: number;
}

interface Line {
  start: number;
  end: number;
  paragraph: Paragraph;
  fragments: Part[];
  width: number;
  /** Whether the text goes on in the next line without a line break in between */
  isWrapped: boolean;
}

const LINE_BREAK = /\r\n?|\n|\u2028|\u2029/g;
const SOFT_HYPHEN = "\u00ad";

/** Rounding must not break lines that are exactly as wide as they may be */
const TOLERANCE = 1e-6;

/** For letters that would be wrong without a plugin, if there is none */
const WITHOUT_RULES = [{ script: NEEDS_PLUGIN }];

const NO_LIGATURES: FontFeatures = { liga: false, clig: false, calt: false };

/** Writing systems whose letters are joined. No space can go between them */
const JOINED =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mandaic}\p{Script=Mongolian}\p{Script=Phags_Pa}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}]/u;

/** They have no look, but the direction of a letter. For text whose first letter was cut off */
const DIRECTION_MARKS: Record<TextDirection, string> = { ltr: "\u200e", rtl: "\u200f" };

/** Dark enough to read it on white, and not only the color says that it is a link */
const LINK_STYLE: TextStyle = { color: "#06c", underline: true };

/** The fonts of a text or a part of it, or else those of links if it is one. None if there are no others */
function ownFonts(
  { font, link }: TextStyle,
  links: TextStyle,
  reporter: Reporter,
): readonly Font[] {
  const fonts = fontsFrom(font, reporter);

  return fonts.length > 0 || !link ? fonts : fontsFrom(links.font, reporter);
}

/**
 * What a part of a text looks like. All styles have only values that can be.
 *
 * @param links How links look. That comes before what is said for the whole text, but not if all of it
 *   is one link
 * @param usual The fonts of what has none of its own
 */
function resolveStyle(
  style: TextStyle,
  base: TextStyle,
  links: TextStyle,
  usual: readonly Font[],
  reporter: Reporter,
): ResolvedStyle {
  const get = <K extends keyof TextStyle>(key: K): TextStyle[K] =>
    style[key] ??
    (style.link ? links[key] : undefined) ??
    base[key] ??
    (base.link ? links[key] : undefined);
  const own = style.color ?? (style.link ? links.color : undefined);
  const outline = get("outline");
  const fonts = ownFonts(style, links, reporter);

  return {
    font: fonts.length > 0 ? fonts : usual,
    fontSize: get("fontSize") ?? 12,
    // A copy, because a gradient goes over all that has the same one
    color: own && isGradient(own) ? { ...own } : (get("color") ?? "#000"),
    underline: get("underline") ?? false,
    strikethrough: get("strikethrough") ?? false,
    outline:
      style.outline && outline?.stroke && isGradient(outline.stroke)
        ? { ...outline, stroke: { ...outline.stroke } }
        : outline,
    letterSpacing: get("letterSpacing") ?? 0,
    rise: get("rise") ?? 0,
    features: get("features") ?? {},
    link: get("link"),
  };
}

/**
 * What is left of texts whose next line is higher than all of the space that there was. The value says
 * whether anybody was told about it.
 */
const hadNoSpace = new WeakMap<object, boolean>();

/**
 * The words in what is left of texts. They are normalized already, and their looks were checked. Each page of
 * a book begins with all that comes after the page before, so to do that again takes longer than to draw it.
 */
const checked = new WeakMap<object, readonly string[]>();

/**
 * Lay out text. The `rest` of a text gets a line at least if there was no space for it before.
 * Otherwise, going on with it would take new pages forever.
 */
export function layOut(
  content: TextContent,
  options: TextOptions = {},
  context: TextContext = {},
): TextLayout {
  const text = new Layout(content, options, context);
  const layout = text.result();
  const isTold = typeof content === "string" ? undefined : hadNoSpace.get(content);

  return isTold === undefined || layout.lines.length > 0 ? layout : text.forced(isTold);
}

/** Fonts have a glyph for "é", but seldom for the accent alone. */
const normalize = (text: string): string =>
  text.normalize("NFC").replace(LINE_BREAK, "\n").replaceAll("\t", "    ");

/** What to write. What is no text is empty, and the same as in a table if it can be written. */
export function contentFrom(content: TextContent, reporter: Reporter): TextContent {
  if (typeof content === "string") {
    return content;
  }

  if (!Array.isArray(content)) {
    return wordsFrom(content, reporter);
  }

  const isRight = (run: unknown): boolean =>
    typeof run === "string" ||
    (typeof run === "object" && run !== null && "text" in run && typeof run.text === "string");

  return content.every(isRight)
    ? content
    : content.map((run: string | TextRun) =>
        isRight(run)
          ? run
          : typeof run === "object" && run !== null
            ? { ...run, text: wordsFrom(run.text, reporter) }
            : wordsFrom(run, reporter),
      );
}

function wordsFrom(given: unknown, reporter: Reporter): string {
  const written = writtenAs(given);

  reportValue(
    reporter,
    `A text cannot be ${whatIs(given)}`,
    written === undefined ? ". Kradat writes nothing" : `. Kradat writes ${written}`,
  );

  return written ?? "";
}

/** Lay out as much of a text as there is space for, which can be nothing. */
export function fitText(
  content: TextContent,
  options: TextOptions,
  context: TextContext,
): TextLayout {
  return new Layout(content, options, context).result();
}

/**
 * How wide a text is if only its own line breaks end its lines, or its longest word. That is less work
 * than to lay it out.
 */
export function widthOfText(
  content: TextContent,
  by: "lines" | "words",
  options: TextOptions,
  context: TextContext,
): number {
  return new Layout(content, { ...options, width: undefined }, context).widest(by);
}

class Layout {
  private readonly options: TextOptions;
  private readonly runs: Run[] = [];
  private readonly text: string;
  /** That of the parts that have none of their own */
  private readonly plain: Look;
  private readonly missing = new MissingLetters();
  private readonly plugins: PluginSet | undefined;
  private readonly cache = new Map<ResolvedStyle, Map<string, Shaped>>();
  private readonly plainStyles = new Map<ResolvedStyle, ResolvedStyle>();
  private readonly reporter: Reporter;
  /** Where lines have to end */
  private readonly width: number | undefined;
  private readonly lineHeight: number | undefined;
  private readonly align: TextOptions["align"];
  private readonly direction: TextDirection | undefined;

  constructor(
    content: TextContent,
    given: TextOptions,
    private readonly context: TextContext,
  ) {
    this.plugins = context.plugins;
    this.reporter = {
      report: (error, ...about) => {
        if (!context.report) {
          throw error;
        }

        context.report(error, ...about);
      },
    };

    let options = optionsOf(given, this.reporter);

    for (const name of ["height", "maxLines"] as const) {
      // Less than nothing can come from a calculation: there is no space for any line then
      if (Number.isNaN(options[name])) {
        reportValue(this.reporter, `The ${name} of text cannot be NaN`, ". Kradat ignores it");
        options = { ...options, [name]: undefined };
      }
    }

    this.options = options;

    const linkStyle = linkStyleOf(options.linkStyle, this.reporter) ?? context.linkStyle ?? "auto";
    const links =
      linkStyle === "auto" ? LINK_STYLE : textStyleOf<TextStyle>(linkStyle || {}, this.reporter);
    const base = textStyleOf(options, this.reporter);

    const chosen = ownFonts(options, links, this.reporter);
    const usual = chosen.length > 0 ? chosen : [getStandardFont("Helvetica")];

    this.plain = { style: resolveStyle({}, base, links, usual, this.reporter), source: {} };

    this.width = this.widthOf(options);
    this.lineHeight = textNumberOf(options.lineHeight, "lineHeight", this.reporter, 0);
    this.align = alignOf(options.align, this.reporter);
    this.direction = wordOf(
      DIRECTION_MARKS,
      options.direction,
      "direction of a text",
      this.reporter,
    );

    const source = contentFrom(content, this.reporter);
    const lookOf = (given: TextStyle): Look => {
      const style = textStyleOf(given, this.reporter);

      return { style: resolveStyle(style, base, links, usual, this.reporter), source: style };
    };
    const known = typeof content === "string" ? undefined : checked.get(content);
    let text = "";

    for (const [i, item] of (typeof source === "string" ? [source] : source).entries()) {
      const isPlain = typeof item === "string";
      const words = isPlain ? item : item.text;
      // Callers can have changed it
      const isChecked = known?.[i] === words;
      const own = isChecked ? words : normalize(words);

      if (own) {
        const run = isPlain
          ? new Run(own, text.length, {}, () => this.plain)
          : new Run(own, text.length, item, lookOf);

        this.runs.push(run);
        text += own;

        // Whatever is wrong with a text is told before anything of it is drawn
        if (!isChecked) {
          run.check();
        }
      }
    }

    this.text = text;
  }

  private widthOf({ width }: TextOptions): number | undefined {
    if (width === undefined || width > 0) {
      return width;
    }

    reportValue(
      this.reporter,
      `The width of text has to be more than 0, not ${width}`,
      ". Kradat does not break the lines",
    );

    return undefined;
  }

  /** A line, although it has no space. */
  forced(isTold: boolean): TextLayout {
    const { height, maxLines = Infinity } = this.options;

    if (!isTold) {
      reportValue(
        this.reporter,
        maxLines < 1
          ? `The maxLines of text cannot be ${maxLines}`
          : `A height of ${height} has no space for a line of the text`,
        ". Kradat draws one line anyway",
      );
    }

    const layout = this.result(Infinity, 1);

    if (layout.rest) {
      hadNoSpace.set(layout.rest, true);
    }

    return layout;
  }

  result(
    height = this.options.height ?? Infinity,
    maxLines = this.options.maxLines ?? Infinity,
  ): TextLayout {
    const { options, width } = this;

    const lines: TextLine[] = [];
    // Long texts are drawn page by page. What comes on the next ones is not divided here
    const source = this.breakIntoLines();
    let line = source.next().value;
    let y = 0;
    let rest: TextRun[] | undefined;

    while (line) {
      const measures = this.measure(line);
      const isLast = lines.length + 1 >= maxLines;

      if (lines.length >= maxLines || y + measures.height > height + TOLERANCE) {
        if (!rest) {
          rest = this.contentFrom(0, line.paragraph);
          hadNoSpace.set(rest, false);
        }

        break;
      }

      // Whether the next line has a place, decides where the dots go
      const next = source.next().value;
      const isCut =
        next !== undefined &&
        (isLast || y + measures.height + this.measure(next).height > height + TOLERANCE);
      const shown = isCut && options.ellipsis ? this.addEllipsis(line) : line;

      if (isCut) {
        // The dots can stand behind all words of the line, and what comes next is not the end of that line
        rest =
          this.text.slice(shown.end, next.start).trim() === ""
            ? this.contentFrom(next.start, next.paragraph)
            : this.contentFrom(shown.end, line.paragraph);

        if (this.measure(next).height > height + TOLERANCE) {
          hadNoSpace.set(rest, false);
        }
      }

      lines.push({
        ...this.place(shown),
        y,
        height: measures.height,
        baseline: y + measures.ascent,
      });
      y += measures.height;
      line = next;
    }

    const missing = this.findMissing();

    return {
      width: width ?? Math.max(0, ...lines.map(line => line.width)),
      height: y,
      lines,
      rest,
      missing,
    };
  }

  /** The width of the widest line or word. Only without a width for the lines. */
  widest(by: "lines" | "words"): number {
    let widest = 0;

    for (const { start, end, paragraph, width } of this.breakIntoLines()) {
      if (by === "lines") {
        widest = Math.max(widest, width);
        continue;
      }

      let at = start;

      for (const { length } of breakLinesInParts(this.text.slice(start, end), this.plugins)) {
        const { width } = this.piece(paragraph, at, at + length);

        at += length;
        // A line can end after it
        widest = Math.max(widest, width + (at < end ? this.hyphenWidth(paragraph, at) : 0));
      }
    }

    return widest;
  }

  private *breakIntoLines(): Generator<Line, undefined> {
    // Not all at once, because this can end long before the text does
    for (let start = 0; start <= this.text.length;) {
      const at = this.text.indexOf("\n", start);
      const end = at < 0 ? this.text.length : at;
      const text = this.text.slice(start, end);
      const direction = this.direction ?? directionOf(text) ?? "ltr";

      yield* this.breakParagraph({
        ...{ start, end, direction },
        levels: levelsOf(text, direction),
        hasJoined: JOINED.test(text),
      });
      start = end + 1;
    }
  }

  private *breakParagraph(paragraph: Paragraph): Generator<Line> {
    const { width = Infinity } = this;
    const { start, end } = paragraph;

    if (width === Infinity) {
      const { fragments, width } = this.piece(paragraph, start, end);

      yield { start, end, paragraph, fragments: [...fragments], width, isWrapped: false };

      return;
    }

    const lineAt = (at: number): Line => ({
      start: at,
      end: at,
      paragraph,
      fragments: [],
      width: 0,
      isWrapped: true,
    });
    let line = lineAt(start);
    /** Spaces at the end of the line so far. They count only if something follows */
    let space = 0;
    /** The last place where the line can end, and what came after it */
    let ending: { end: number; width: number; count: number } | undefined;
    let waiting: Piece[] = [];

    const add = (piece: Piece) => {
      line.fragments.push(...piece.fragments);
      line.width += space + piece.width;
      line.end = piece.end;
      space = piece.space;
      waiting.push(piece);

      // In the middle of a word, only if its hyphen fits too
      if (line.width + this.hyphenWidth(paragraph, line.end) <= width + TOLERANCE) {
        ending = { end: line.end, width: line.width, count: line.fragments.length };
        waiting = [];
      }
    };

    /** The line until where it can end. The next one begins with what came after that */
    const wrap = (next: number): Line => {
      const ended = line;
      const moved = ending ? waiting : [];

      // Without such a place, the word is broken without a hyphen, as anywhere else
      if (ending) {
        ended.end = ending.end;
        ended.width = ending.width;
        ended.fragments.length = ending.count;
        this.addHyphen(ended);
      }

      line = lineAt(moved.length > 0 ? moved[0].start : next);
      space = 0;
      ending = undefined;
      waiting = [];
      moved.forEach(add);

      return ended;
    };

    const fits = (piece: Piece) => line.width + space + piece.width <= width + TOLERANCE;

    let at = start;

    for (const text of breakLinesInParts(this.text.slice(start, end), this.plugins)) {
      const piece = this.piece(paragraph, at, at + text.length);

      while (line.fragments.length > 0 && !fits(piece)) {
        yield wrap(at);
      }

      if (fits(piece)) {
        add(piece);
      } else {
        // Too long for any line: it has to be broken somewhere
        const chars = charactersOf(text);

        for (let first = 0; first < chars.length;) {
          const count = this.countFitting(paragraph, at, chars, first, width);
          const { length } = chars.slice(first, first + count).join("");

          if (line.fragments.length > 0) {
            yield wrap(at);
          }

          add(this.piece(paragraph, at, at + length));
          at += length;
          first += count;
        }

        continue;
      }

      at += text.length;
    }

    line.end = end;
    line.isWrapped = false;
    yield line;
  }

  /**
   * How many characters of a long word fit into a line, from one of them on, but at least one. They
   * are measured together, because letters can be joined.
   */
  private countFitting(
    paragraph: Paragraph,
    at: number,
    chars: readonly string[],
    first: number,
    width: number,
  ): number {
    const fits = (count: number): boolean => {
      const { length } = chars.slice(first, first + count).join("");

      return this.piece(paragraph, at, at + length).width <= width + TOLERANCE;
    };
    let [low, high] = [1, 2];

    // A line can be a small part of the word, so this does not begin in the middle of it
    while (first + high < chars.length && fits(high)) {
      low = high;
      high *= 2;
    }

    high = Math.min(high, chars.length - first);

    while (low < high) {
      const middle = Math.ceil((low + high) / 2);

      if (fits(middle)) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }

    return low;
  }

  /** The hyphen of a line that ends there, in the middle of a word. */
  private hyphenAt(paragraph: Paragraph, end: number): Shaped | undefined {
    return this.text[end - 1] === SOFT_HYPHEN
      ? this.shape("-", this.runAt(end - 1).look.style, this.levelAt(paragraph, end - 1))
      : undefined;
  }

  private hyphenWidth(paragraph: Paragraph, end: number): number {
    return this.hyphenAt(paragraph, end)?.width ?? 0;
  }

  /** The text of a line that ends in the middle of a word shows a hyphen there. */
  private addHyphen(line: Line): void {
    const hyphen = this.hyphenAt(line.paragraph, line.end);

    if (hyphen) {
      const [first] = hyphen.fragments;

      // The text has the character already
      line.fragments.push({
        ...first,
        text: "",
        glyphs: first.glyphs.map(glyph => ({ ...glyph, text: SOFT_HYPHEN })),
      });
      line.width += hyphen.width;
    }
  }

  /** Which run a character belongs to. */
  private indexOfRun(at: number): number {
    let [low, high] = [0, this.runs.length - 1];

    while (low < high) {
      const middle = Math.ceil((low + high) / 2);

      if (this.runs[middle].start <= at) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }

    return low;
  }

  private runAt(index: number): Run {
    // An empty text has no runs, but still the height of a line
    return this.runs[this.indexOfRun(index)] ?? new Run("", 0, {}, () => this.plain);
  }

  private levelAt({ start, levels, direction }: Paragraph, at: number): number {
    return levels?.[at - start] ?? (direction === "rtl" ? 1 : 0);
  }

  /** The glyphs for a part of the text. */
  private piece(paragraph: Paragraph, start: number, end: number): Piece {
    const shaped: Shaped[] = [];

    for (let i = this.indexOfRun(start); this.runs[i]?.start < end; i++) {
      const run = this.runs[i];
      const runEnd = Math.min(end, run.start + run.text.length);

      for (let at = Math.max(start, run.start); at < runEnd;) {
        const level = this.levelAt(paragraph, at);
        let next = at + 1;

        while (next < runEnd && this.levelAt(paragraph, next) === level) {
          next++;
        }

        shaped.push(
          this.shape(
            this.text.slice(at, next),
            run.look.style,
            level,
            paragraph.hasJoined ? this.joinedTo(at, next) : NOTHING_AROUND,
          ),
        );
        at = next;
      }
    }

    return {
      start,
      end,
      ...(shaped.length === 1
        ? shaped[0]
        : withWidths(shaped.flatMap(({ fragments }) => fragments))),
    };
  }

  /** The letters around a part of the text, if they are joined to it. They change its look */
  private joinedTo(start: number, end: number): TextAround {
    const { text } = this;
    const isJoined = (at: number) =>
      at > 0 &&
      at < text.length &&
      JOINED.test(text.slice(at - 1, at + 1)) &&
      !/\s/.test(text.slice(at - 1, at + 1));

    return {
      before: isJoined(start) ? text.slice(Math.max(0, start - MAX_AROUND), start) : "",
      after: isJoined(end) ? text.slice(end, end + MAX_AROUND) : "",
    };
  }

  private shape(
    text: string,
    style: ResolvedStyle,
    level: number,
    around: TextAround = NOTHING_AROUND,
  ): Shaped {
    const direction = level % 2 ? "rtl" : "ltr";
    const key = `${level}\n${around.before}\n${text}\n${around.after}`;
    let known = this.cache.get(style);

    if (!known) {
      known = new Map();
      this.cache.set(style, known);
    }

    let shaped = known.get(key);

    if (!shaped) {
      const fragments = this.divideByFont(text, style).map(([part, font], i, parts): Part => {
        const glyphs = spread(
          this.glyphsOf(part, font, style, direction, {
            before: i === 0 ? around.before : "",
            after: i === parts.length - 1 ? around.after : "",
          }),
          JOINED.test(part) ? 0 : style.letterSpacing,
          style.fontSize,
          direction,
        );

        return {
          text: part,
          font,
          style,
          direction,
          level,
          glyphs,
          x: 0,
          width: widthOf(glyphs, style),
        };
      });
      shaped = withWidths(fragments);
      known.set(key, shaped);
    }

    return shaped;
  }

  /** The parts of the text with the font for each: the first one that has all of a character. */
  private divideByFont(
    text: string,
    { font: fonts }: ResolvedStyle,
  ): Array<[text: string, font: Font]> {
    const [first] = fonts;

    if (fonts.length === 1 || findMissingLetters(first, text).length === 0) {
      return [[text, first]];
    }

    const parts: Array<[string, Font]> = [];

    for (const char of charactersOf(text)) {
      const last = parts.at(-1);
      const font =
        // Spaces do not change the font
        (last && isSpace(char) && findMissingLetters(last[1], char).length === 0
          ? last[1]
          : undefined) ??
        fonts.find(font => findMissingLetters(font, char).length === 0) ??
        first;

      if (last?.[1] === font) {
        last[0] += char;
      } else {
        parts.push([char, font]);
      }
    }

    return parts;
  }

  /** Puts letters next to each other whose rules only a plugin would know. */
  private shaperWithoutRules(font: Font): TextShaper {
    return {
      shape: (text, _features, direction) => {
        const glyphs = shapeSimply(font.file, text, direction);

        this.missing.addWithoutRules(glyphs, font);

        return glyphs;
      },
    };
  }

  private glyphsOf(
    text: string,
    font: Font,
    { features, letterSpacing }: ResolvedStyle,
    direction: TextDirection,
    { before, after }: TextAround,
  ): ShapedGlyph[] {
    const runs = (this.plugins?.shaperRuns(text, font) ?? [{ text, owner: undefined }]).flatMap(
      ({ text, owner }) =>
        owner
          ? [{ text, shaper: owner.shaper }]
          : splitByScript(text, NEEDS_PLUGIN.test(text) ? WITHOUT_RULES : []).map(run => ({
              text: run.text,
              shaper: run.owner && this.shaperWithoutRules(font),
            })),
    );
    // Letters that are joined would stay close together
    const used =
      letterSpacing !== 0 && !JOINED.test(text) ? { ...NO_LIGATURES, ...features } : features;
    const shaped = runs.map((run, i) =>
      run.shaper
        ? run.shaper.shape(run.text, used, direction, {
            before: i === 0 ? before : "",
            after: i === runs.length - 1 ? after : "",
          })
        : font.shape(run.text, used, direction),
    );
    const glyphs = (direction === "rtl" ? shaped.reverse() : shaped).flat();

    for (const { glyph, text } of glyphs) {
      if (glyph === 0) {
        for (const char of text) {
          if (!isInvisible(char)) {
            this.missing.addWithoutGlyph(char);
          }
        }
      }
    }

    return glyphs;
  }

  /** What is not as it should be. Throws an error for it if that is what the caller wants. */
  private findMissing(): PdfError[] {
    const missing = this.missing.list(() =>
      this.runs.flatMap(({ look }) => look.style.font.map(({ name }) => name)),
    );

    if (missing.length > 0 && (this.context.stopsAtMissing ?? isDevelopment())) {
      throw missing[0];
    }

    return missing;
  }

  /** How high a line is, and how much of that is above the baseline. */
  private measure({ start, fragments }: Line): { ascent: number; height: number } {
    const { lineHeight } = this;
    const fallback = this.runAt(start);
    const items = fragments.length
      ? fragments
      : [{ font: fallback.look.style.font[0], style: fallback.look.style }];
    let [above, below] = [0, 0];

    for (const { font, style } of items) {
      // With a fixed height, other fonts for some letters must not move the line
      const { ascent, descent, lineGap } = (lineHeight === undefined ? font : style.font[0])
        .metrics;
      const scale = style.fontSize / 1000;
      const content = (ascent - descent) * scale;
      const total =
        lineHeight === undefined ? content + lineGap * scale : lineHeight * style.fontSize;
      // Space is added above and below, half of it each
      const extra = (total - content) / 2;

      above = Math.max(above, ascent * scale + extra + style.rise);
      below = Math.max(below, -descent * scale + extra - style.rise);
    }

    return { ascent: above, height: above + below };
  }

  /** Put the parts of a line next to each other. */
  private place(line: Line): Pick<TextLine, "x" | "width" | "text" | "fragments"> {
    const { width } = this;
    const isTurned = line.paragraph.direction === "rtl";
    const { align = isTurned && width !== undefined ? "right" : "left" } = this;
    // The spaces at the end are outside of the line, and always go the way of the paragraph (L1)
    const { words, spaces } = splitSpaces(line.fragments);
    const base = isTurned ? 1 : 0;
    const parts = [
      ...(align === "justify" && line.isWrapped && width !== undefined
        ? justify(words, width - line.width)
        : words),
      ...spaces.map(part => ({
        ...part,
        level: base,
        // Lines under the text and links do not go on where the next word had no place
        style: line.isWrapped ? this.plainStyle(part.style) : part.style,
      })),
    ];
    const lineWidth = widthOfAll(parts) - widthOfAll(spaces);
    const groups: Part[][] = [];

    for (const place of visualOrder(parts.map(({ level }) => level))) {
      const part = parts[place];
      const group = groups.at(-1);
      const last = group?.[0];

      // The words of a line with the same look belong together
      if (last?.font === part.font && last.style === part.style && last.level === part.level) {
        group?.push(part);
      } else {
        groups.push([part]);
      }
    }

    let x = isTurned ? 0 - widthOfAll(spaces) : 0;
    const fragments = groups.map(group => {
      const { level, ...fragment } = group.length === 1 ? group[0] : joinParts(group);

      fragment.x = x;
      x += fragment.width;

      return fragment;
    });

    const free = (width ?? 0) - lineWidth;
    const isRight = align === "right" || (align === "justify" && isTurned && width !== undefined);

    return {
      x: isRight ? free : align === "center" ? free / 2 : 0,
      width: lineWidth,
      text: parts.map(({ text }) => text).join(""),
      fragments,
    };
  }

  private plainStyle(style: ResolvedStyle): ResolvedStyle {
    if (!style.underline && !style.strikethrough && !style.link) {
      return style;
    }

    let plain = this.plainStyles.get(style);

    if (!plain) {
      plain = { ...style, underline: false, strikethrough: false, link: undefined };
      this.plainStyles.set(style, plain);
    }

    return plain;
  }

  /** The line with dots at the end, and as much of its text as fits before them. */
  private addEllipsis(line: Line): Line {
    const { width = Infinity } = this;
    const { style } = this.runAt(Math.max(line.end - 1, line.start)).look;
    const dots = this.shape("…", style, line.paragraph.direction === "rtl" ? 1 : 0);
    const dotsWidth = dots.width + dots.space;
    const chars = charactersOf(this.text.slice(line.start, line.end).trimEnd());

    for (;;) {
      const end = line.start + chars.join("").trimEnd().length;
      const piece = this.piece(line.paragraph, line.start, end);

      if (chars.length === 0 || piece.width + dotsWidth <= width + TOLERANCE) {
        return {
          ...line,
          end,
          fragments: [...piece.fragments, ...dots.fragments],
          width: piece.width + dotsWidth,
          isWrapped: false,
        };
      }

      chars.pop();
    }
  }

  /** The text from a place in a paragraph on, with its looks. */
  private contentFrom(start: number, paragraph: Paragraph): TextRun[] {
    const rest = this.runs
      .slice(this.indexOfRun(start))
      .filter(run => run.start + run.text.length > start)
      .map(run => run.from(start));

    if (this.direction === undefined && rest.length > 0) {
      const { direction, end } = paragraph;

      // The letter that has decided about the direction may be gone
      if ((directionOf(this.text.slice(start, end)) ?? "ltr") !== direction) {
        rest[0].text = DIRECTION_MARKS[direction] + rest[0].text;
      }
    }

    checked.set(
      rest,
      rest.map(({ text }) => text),
    );

    return rest;
  }
}

const NOTHING_AROUND: TextAround = { before: "", after: "" };
/** A letter with all its signs */
const MAX_AROUND = 5;

const isSpace = (text: string): boolean => /^[ \u1680\u2000-\u200a\u205f\u3000]+$/.test(text);

const widthOf = (glyphs: readonly ShapedGlyph[], { fontSize: size }: ResolvedStyle): number =>
  (glyphs.reduce((sum, { advance }) => sum + advance, 0) * size) / 1000;

const widthOfAll = (fragments: readonly TextFragment[]): number =>
  fragments.reduce((sum, { width }) => sum + width, 0);

function withWidths(fragments: readonly Part[]): Shaped {
  const space = widthOfAll(splitSpaces(fragments).spaces);

  return { fragments, width: widthOfAll(fragments) - space, space };
}

/** Make one part of several with the same look, which are in the order that people see. */
function joinParts(parts: readonly Part[]): Part {
  const [first] = parts;
  const glyphs: ShapedGlyph[] = [];
  let text = "";

  for (const part of parts) {
    text = first.level % 2 ? part.text + text : text + part.text;

    for (const glyph of part.glyphs) {
      glyphs.push(glyph);
    }
  }

  return { ...first, text, glyphs, width: widthOfAll(parts) };
}

/** Divide the parts of a line into those that are seen, and the spaces at the end of the text. */
function splitSpaces(parts: readonly Part[]): { words: Part[]; spaces: Part[] } {
  const words = [...parts];
  const spaces: Part[] = [];

  for (let part = words.pop(); part; part = words.pop()) {
    const { text, glyphs, style, direction } = part;
    const inOrder = direction === "rtl" ? glyphs.toReversed() : glyphs;
    const count = inOrder.length - 1 - inOrder.findLastIndex(({ text }) => !isSpace(text));
    const length = inOrder
      .slice(inOrder.length - count)
      .reduce((sum, { text }) => sum + text.length, 0);

    if (count === 0) {
      words.push(part);
      break;
    }

    if (count === glyphs.length) {
      spaces.unshift(part);
      continue;
    }

    const at = direction === "rtl" ? count : glyphs.length - count;
    const [left, right] = [glyphs.slice(0, at), glyphs.slice(at)];
    const [seen, blank] = direction === "rtl" ? [right, left] : [left, right];

    words.push({
      ...part,
      text: text.slice(0, text.length - length),
      glyphs: seen,
      width: widthOf(seen, style),
    });
    spaces.unshift({
      ...part,
      text: text.slice(text.length - length),
      glyphs: blank,
      width: widthOf(blank, style),
    });
    break;
  }

  return { words, spaces };
}

/** Make the spaces between words wider. */
function justify(parts: readonly Part[], free: number): readonly Part[] {
  const count = parts.reduce(
    (sum, { glyphs }) => sum + glyphs.filter(({ text }) => isSpace(text)).length,
    0,
  );

  return count === 0
    ? parts
    : parts.map(part => {
        const more = (free * 1000) / count / part.style.fontSize;
        const glyphs = part.glyphs.map(glyph =>
          isSpace(glyph.text) ? { ...glyph, advance: glyph.advance + more } : glyph,
        );

        return { ...part, glyphs, width: widthOf(glyphs, part.style) };
      });
}

/** Add space behind each letter. */
function spread(
  glyphs: ShapedGlyph[],
  spacing: number,
  size: number,
  direction: TextDirection,
): ShapedGlyph[] {
  const more = (spacing * 1000) / size;

  if (more === 0) {
    return glyphs;
  }

  return direction === "ltr"
    ? glyphs.map((glyph, i) =>
        // The signs on top of a letter come before the space
        glyphs[i + 1]?.advance === 0 ? glyph : { ...glyph, advance: glyph.advance + more },
      )
    : // The space is on the left, and so are the signs, which are drawn before their letter
      glyphs.map(glyph => ({
        ...glyph,
        x: (glyph.x ?? 0) + more,
        advance: glyph.advance && glyph.advance + more,
      }));
}
