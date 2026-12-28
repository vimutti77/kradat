/** Writes text that is laid out (ISO 32000-1, 9.4). */

import type { DocumentFonts } from "../fonts/document-font";
import type { ShapedGlyph } from "../fonts/shaping";
import { type PdfArray, PdfDict, PdfName, type PdfRef, PdfString } from "../syntax/values";
import type { ContentWriter, Resources } from "./content";
import type { TextFragment, TextLayout } from "./text-layout";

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
  const writer = new TextWriter(target, fonts);

  if (layout.lines.some(line => line.fragments.length > 0)) {
    out.op("BT");

    for (const line of layout.lines) {
      for (const fragment of line.fragments) {
        writer.show(fragment, x + line.x + fragment.x, y + line.baseline);
      }
    }

    out.op("ET");
  }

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

  show({ glyphs, font, style }: TextFragment, x: number, y: number): void {
    const { out } = this;
    const spacing = (style.letterSpacing * 1000) / style.size;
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

    const showGlyph = ({ glyph, text, advance, x: right = 0, y: up = 0 }: ShapedGlyph) => {
      const { ref, code } = documentFont.encode(glyph, text);

      this.use(ref, style.size, style.rise + (up * style.size) / 1000);

      // Smaller differences than this cannot be seen, and do not add up
      const back = Math.round(this.pen - this.place - right);

      if (back !== 0) {
        this.flushCodes();
        this.parts.push(back);
        this.pen -= back;
      }

      this.codes.push(code);
      this.pen += font.file.width(glyph);
      this.place += advance + (advance === 0 ? 0 : spacing);
    };

    for (let i = 0; i < glyphs.length;) {
      const next = glyphs.findIndex(({ text }, index) => index > i && text !== "");
      const end = next < 0 ? glyphs.length : next;

      if (end > i + 1) {
        // Several glyphs for one text: say it once for all of them (14.9.4)
        this.flush();
        out.value(PdfName.of("Span"));
        out.value(new PdfDict({ ActualText: PdfString.ofText(glyphs[i].text) })).op("BDC");
        glyphs.slice(i, end).forEach(showGlyph);
        this.flush();
        out.op("EMC");
      } else {
        showGlyph(glyphs[i]);
      }

      i = end;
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
      this.parts.push(
        new PdfString(
          Uint8Array.from(codeSize === 1 ? codes : codes.flatMap(code => [code >> 8, code & 0xff])),
          codeSize === 2,
        ),
      );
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
