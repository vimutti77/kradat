/** Finds the glyphs that the content of a page shows, and where they are (ISO 32000-1, 9.4). */

import { directionOf, levelsOf, visualOrder } from "../fonts/bidi";
import { usualText } from "../fonts/private-use";
import { type PdfFont, readFont } from "../fonts/read-font";
import { Matrix } from "../graphics/matrix";
import {
  ContentWalker,
  type Mark,
  matrixOf,
  nameOf,
  type WalkOptions,
} from "../graphics/walk-content";
import {
  deref,
  isName,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { clustersOf, joinText } from "./letters";

/** A glyph on a page. Positions count from the top left, with y going down. */
export interface PlacedGlyph {
  text: string;
  /** Where it starts, on the line that letters stand on. In the middle of vertical text */
  x: number;
  y: number;
  /** The step to the next glyph, without space that is added between letters */
  dx: number;
  dy: number;
  /** The direction of the text, 1 long */
  alongX: number;
  alongY: number;
  /** The way up, as long as the font size */
  upX: number;
  upY: number;
  font: PdfFont;
  /** Whether signs are known to be behind their letter, because the file has the text for it */
  isInOrder?: boolean;
  /** All glyphs of the same `/ActualText`, if they say the same as that. There are no other spaces between them */
  marked?: readonly PlacedGlyph[];
}

/**
 * Find the rings of the vowel "am" in Thai and Lao, which is a ring and "aa". The glyph of the ring
 * often has no character in the font, and then Office says that it is a space. But spaces have a width.
 */
function findRings(glyphs: PlacedGlyph[]): void {
  for (const [i, { text }] of glyphs.entries()) {
    const isLao = text === "\u0eb2";

    if (text !== "\u0e32" && !isLao) {
      continue;
    }

    // The tone mark can be in between
    const at = i - (/^[\u0e48-\u0e4b\u0ec8-\u0ecb]$/.test(glyphs[i - 1]?.text) ? 2 : 1);
    const ring = glyphs[at];

    if (ring?.text === " " && ring.dx === 0 && ring.dy === 0) {
      ring.text = isLao ? "\u0ecd" : "\u0e4d";
    }
  }
}

/** The font size as shown. Letters that lean to the side are not larger because of that */
export const sizeOf = ({ alongX, alongY, upX, upY }: PlacedGlyph): number =>
  Math.abs(alongX * upY - alongY * upX);

export interface ReadOptions extends WalkOptions {
  fonts?: FontCache;
}

/** What viewers use if a page does not have the font that its content asks for */
const FALLBACK = new PdfDict({
  Type: PdfName.of("Font"),
  Subtype: PdfName.of("Type1"),
  BaseFont: PdfName.of("Helvetica"),
  Encoding: PdfName.of("WinAnsiEncoding"),
});

/** Reading a font takes much longer than using it. */
export class FontCache {
  private readonly fonts = new Map<PdfDict, PdfFont>();

  get(dict = FALLBACK): PdfFont {
    let font = this.fonts.get(dict);

    if (!font) {
      font = readFont(dict);
      this.fonts.set(dict, font);
    }

    return font;
  }
}

export function readGlyphs(content: Uint8Array, options: ReadOptions): PlacedGlyph[] {
  const reader = new GlyphReader(options);

  reader.read(content, options.resources, options.matrix);

  findRings(reader.glyphs);

  return reader.glyphs;
}

/** What `q` keeps, and `Q` brings back */
interface State {
  matrix: Matrix;
  font: PdfFont | undefined;
  size: number;
  letterSpacing: number;
  wordSpacing: number;
  /** The width of letters, as a part of the usual one */
  scale: number;
  leading: number;
  rise: number;
  /** Whether letters are filled, are lines, or cut other things off (table 106) */
  mode: number;
}

const INITIAL: State = {
  matrix: Matrix.identity,
  font: undefined,
  size: 1,
  letterSpacing: 0,
  wordSpacing: 0,
  scale: 1,
  leading: 0,
  rise: 0,
  mode: 0,
};

export class GlyphReader extends ContentWalker<State> {
  readonly glyphs: PlacedGlyph[] = [];
  /** Whether to give all glyphs, also signs that nobody knows the text of */
  protected readonly isExact: boolean = false;
  /** How far text has gone along its lines, in its own units */
  protected distance = 0;
  private readonly fonts: FontCache;
  /** Where the next glyph goes, and where the line started */
  protected text = Matrix.identity;
  protected line = Matrix.identity;

  constructor(options: ReadOptions) {
    super(options, INITIAL);
    this.fonts = options.fonts ?? new FontCache();
  }

  protected get count(): number {
    return this.glyphs.length;
  }

  override read(content: Uint8Array, resources: PdfDict, matrix: Matrix): void {
    const { text, line } = this;

    super.read(content, resources, matrix);
    Object.assign(this, { text, line });
  }

  protected override run(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const { state } = this;
    const number = (index: number): number => {
      const value = operands[index];

      return typeof value === "number" ? value : 0;
    };

    switch (operator) {
      case "BT":
        this.text = Matrix.identity;
        this.line = Matrix.identity;
        break;
      case "Tf":
        this.setFont(resources.dict("Font")?.get(nameOf(operands[0])), number(1));
        break;
      case "gs":
        this.useStates(resources.dict("ExtGState")?.dict(nameOf(operands[0])));
        break;
      case "Tc":
        state.letterSpacing = number(0);
        break;
      case "Tw":
        state.wordSpacing = number(0);
        break;
      case "Tz":
        state.scale = number(0) / 100;
        break;
      case "TL":
        state.leading = number(0);
        break;
      case "Ts":
        state.rise = number(0);
        break;
      case "Tr":
        state.mode = number(0);
        break;
      case "Td":
        this.nextLine(number(0), number(1));
        break;
      case "TD":
        state.leading = -number(1);
        this.nextLine(number(0), number(1));
        break;
      case "Tm":
        this.line = matrixOf(operands);
        this.text = this.line;
        break;
      case "T*":
        this.nextLine(0, -state.leading);
        break;
      case "Tj":
        this.show(operands[0]);
        break;
      case "'":
        this.nextLine(0, -state.leading);
        this.show(operands[0]);
        break;
      case '"':
        state.wordSpacing = number(0);
        state.letterSpacing = number(1);
        this.nextLine(0, -state.leading);
        this.show(operands[2]);
        break;
      case "TJ":
        for (const item of Array.isArray(operands[0]) ? operands[0] : []) {
          if (typeof item === "number") {
            this.move((-item / 1000) * state.size);
          } else {
            this.show(item);
          }
        }

        break;
      default:
        super.run(operator, operands, resources, start, end);
    }
  }

  private setFont(value: PdfValue | undefined, size: number): void {
    this.state.font = this.fonts.get(toDict(value));
    this.state.size = size;
  }

  private useStates(dict: PdfDict | undefined): void {
    const [font, size] = dict?.array("Font") ?? [];

    if (font !== undefined && typeof size === "number") {
      this.setFont(font, size);
    }
  }

  private nextLine(x: number, y: number): void {
    this.line = Matrix.translate(x, y).andThen(this.line);
    this.text = this.line;
  }

  /** Go on along the line, by a distance in the units of the text. */
  private move(distance: number): void {
    const { font, scale } = this.state;

    this.distance += distance;
    this.text = (
      font?.vertical ? Matrix.translate(0, distance) : Matrix.translate(distance * scale, 0)
    ).andThen(this.text);
  }

  private show(value: PdfValue | undefined): void {
    const { font, size, letterSpacing, wordSpacing, scale, rise, matrix } = this.state;

    if (!font || !(value instanceof PdfString)) {
      return;
    }

    const { vertical } = font;
    const { isHidden } = this;
    // Within a string, the text only goes on along its line. All else is the same for each glyph
    const toPage = this.text.andThen(matrix);
    const [rightX, rightY] = [toPage.a * size * scale, toPage.b * size * scale];
    const height = size * font.scale;
    const [topX, topY] = [toPage.c * height, toPage.d * height];
    const [stepX, stepY] = vertical ? [topX, topY] : [rightX, rightY];
    // Vertical text goes down
    const length = (Math.hypot(stepX, stepY) || 1) * (vertical ? -1 : 1);
    const [alongX, alongY] = [stepX / length, stepY / length];
    let distance = 0;

    for (const glyph of font.glyphs(value.bytes)) {
      const { code, size: bytes } = glyph;
      const advance = glyph.advance / 1000;
      // Something is there, but nobody can tell what
      const text =
        glyph.text === undefined ? (advance === 0 ? "" : "\ufffd") : usualText(glyph.text);

      if ((text !== "" || this.isExact) && !isHidden) {
        const { x, y } = toPage.apply(
          vertical ? { x: 0, y: rise + distance } : { x: distance * scale, y: rise },
        );
        const placed: PlacedGlyph = {
          text,
          x,
          y,
          dx: stepX * advance,
          dy: stepY * advance,
          alongX,
          alongY,
          // Vertical text has its sides where other text has its top
          upX: vertical ? rightX : topX,
          upY: vertical ? rightY : topY,
          font,
        };

        if (this.isExact || this.isOnPage(placed)) {
          this.glyphs.push(placed);
        }
      }

      distance += advance * size + letterSpacing + (code === 32 && bytes === 1 ? wordSpacing : 0);
    }

    this.move(distance);
  }

  /** Whether the middle of a glyph is on the page. */
  private isOnPage({ x, y, dx, dy, upX, upY }: PlacedGlyph): boolean {
    const { width, height } = this.options;
    const [middleX, middleY] = [x + dx / 2 + upX * 0.3, y + dy / 2 + upY * 0.3];

    return middleX >= 0 && middleX <= width && middleY >= 0 && middleY <= height;
  }

  /** Give the glyphs the text that they stand for together (14.9.4). */
  protected override onMarkEnd({ properties, start }: Mark): void {
    if (start >= this.glyphs.length) {
      return;
    }

    const actualText = properties?.text("ActualText");

    if (actualText === undefined) {
      return;
    }

    const glyphs = this.glyphs.slice(start);
    const clean = (text: string) => text.normalize("NFKC").replace(/[\u200b\ufeff]/g, "");
    const text = clean(actualText);

    const isSame = (order: readonly PlacedGlyph[]) => clean(joinText(order)) === text;

    // Most often the glyphs say the same, and know better where each part of the text is
    if (isSame(glyphs)) {
      for (const glyph of glyphs) {
        glyph.marked = glyphs;
      }

      return;
    }

    const turned = glyphs.toReversed();

    this.glyphs.length = start;
    this.glyphs.push(
      ...(directionOf(text) === "rtl" && isSame(turned)
        ? clustersOf(turned).reverse().flat()
        : spreadText(actualText, glyphs)
      ).map(glyph => ({ ...glyph, isInOrder: true })),
    );
  }
}

/** Divide the place of some glyphs among the letters of another text, as it would be seen. */
function spreadText(text: string, glyphs: readonly PlacedGlyph[]): PlacedGlyph[] {
  const { alongX, alongY } = glyphs[0];
  const places = glyphs.map(({ x, y, dx, dy }) => {
    const [start, end] = [x * alongX + y * alongY, (x + dx) * alongX + (y + dy) * alongY];

    return [Math.min(start, end), Math.max(start, end)];
  });
  // Signs can be drawn before their letter, and above it
  const letter = glyphs.reduce((a, b) => (Math.hypot(b.dx, b.dy) > Math.hypot(a.dx, a.dy) ? b : a));
  const start = Math.min(...places.map(([start]) => start));
  const end = Math.max(...places.map(([, end]) => end));
  const from = start - (letter.x * alongX + letter.y * alongY);

  const letters = clustersOf(Array.from(text, char => ({ text: char })));
  const levels = levelsOf(text, directionOf(text) ?? "ltr");
  let at = 0;
  const order = visualOrder(
    letters.map(signs => {
      const level = levels?.[at] ?? 0;

      at += signs.reduce((sum, { text }) => sum + text.length, 0);

      return level;
    }),
  );
  const width = (end - start) / Math.max(letters.length, 1);

  return order.flatMap((index, place) =>
    letters[index].map(({ text }, i) => {
      const along = from + width * place;
      const length = i === 0 ? width : 0;

      return {
        ...letter,
        text,
        x: letter.x + along * alongX,
        y: letter.y + along * alongY,
        dx: length * alongX,
        dy: length * alongY,
      };
    }),
  );
}
