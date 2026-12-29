/** Writes text that is laid out (ISO 32000-1, 9.4). */

import type { DocumentFonts } from "../fonts/document-font";
import { isInvisible, type ShapedGlyph } from "../fonts/shaping";
import { type PdfArray, PdfDict, PdfName, type PdfRef, PdfString } from "../syntax/values";
import type { ContentWriter, Resources } from "./content";
import { setStroke } from "./stroke";
import type { TextFragment, TextLayout, TextStyle } from "./text-layout";

/** Below the letters and thick enough for all fonts, as parts of the size */
const UNDERLINE = { y: 0.1, height: 0.06 };
/** Through the middle of small letters */
const STRIKETHROUGH = { y: -0.28, height: 0.06 };

/** Draws text with its top left corner at a position, with y going down. */
export function drawLayout(
  target: { out: ContentWriter; resources: Resources },
  fonts: DocumentFonts,
  layout: TextLayout,
  x: number,
  y: number,
): void {
  const { out } = target;
  let writer: TextWriter | undefined;
  let outline: TextStyle["outline"];
  const end = (): void => {
    if (writer) {
      out.op("ET");
    }

    if (outline) {
      out.op("Q");
    }
  };

  for (const line of layout.lines) {
    for (const fragment of line.fragments) {
      if (!writer || fragment.style.outline !== outline) {
        end();
        outline = fragment.style.outline;

        if (outline) {
          out.op("q");
          setStroke(out, { stroke: "#000", ...outline });
          // Only the line, or the letters with it (table 106)
          out.op("Tr", outline.hollow ? 1 : 2);
        }

        out.op("BT");
        writer = new TextWriter(target, fonts);
      }

      writer.show(fragment, x + line.x + fragment.x, y + line.baseline);
    }
  }

  end();

  for (const line of layout.lines) {
    for (const { style, width, x: left } of line.fragments) {
      for (const { y: offset, height } of [
        ...(style.underline ? [UNDERLINE] : []),
        ...(style.strikethrough ? [STRIKETHROUGH] : []),
      ]) {
        out
          .color(style.color, "fill")
          .op(
            "re",
            x + line.x + left,
            y + line.baseline - style.rise + offset * style.size,
            width,
            height * style.size,
          )
          .op("f");
      }
    }
  }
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
 * Chrome sorts such signs by their position, and gives them to the next letter or word.
 */
const needsText = (word: readonly ShapedGlyph[]): boolean =>
  word.some(({ text, x = 0, y = 0 }) => text === "" || y !== 0 || x < -SPACE);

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
    target: { out: ContentWriter; resources: Resources },
    private readonly fonts: DocumentFonts,
  ) {
    this.out = target.out;
    this.resources = target.resources;
  }

  show({ glyphs, font, style, direction }: TextFragment, x: number, y: number): void {
    const { out } = this;
    const documentFont = this.fonts.get(font);

    if (style.color !== this.color) {
      out.color(style.color, "fill");
      this.color = style.color;
    }

    // Letters stand upright only if y goes up
    out.op("Tm", 1, 0, 0, -1, x, y);
    this.codeSize = documentFont.codeSize;
    this.pen = 0;
    this.place = 0;

    const showGlyph = ({ glyph, text, advance, x = 0, y: up = 0 }: ShapedGlyph) => {
      const { ref, code } = documentFont.encode(glyph, text);
      const width = font.file.width(glyph);
      // Programs that go by the places would find it behind the next letter
      const right = advance === 0 && isInvisible(text) ? x - width / 2 : x;

      this.use(ref, style.size, style.rise + (up * style.size) / 1000);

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
