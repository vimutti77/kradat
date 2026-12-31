/** Takes things out of the content of a page, and leaves the rest where it is (ISO 32000-1, 7.8.2). */

import { ContentWriter } from "../graphics/content";
import type { Matrix } from "../graphics/matrix";
import { isOperator, readContent } from "../graphics/read-content";
import type { PdfDict, PdfValue } from "../syntax/values";
import { GlyphReader } from "./read-glyphs";

/** Operators that make a path (8.5.2) */
const PATHS = new Set(["m", "l", "c", "v", "y", "h", "re"]);
/** Operators that draw a path, or end it without that (8.5.3) */
const PAINTS = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n"]);
/** Operators that show text (9.4.3) */
const SHOWS = new Set(["Tj", "TJ", "'", '"']);

/** What an operator is for */
export type OperatorKind = "path" | "paint" | "text" | "other";

/** A mark that is open */
export interface OpenMark {
  /** Whether it stays in the content */
  isKept: boolean;
  /** The number of a part that has a tag */
  number: number | undefined;
  /** Whether nothing is in it, and whether something was taken out of it */
  isEmpty: boolean;
  isCut: boolean;
}

export abstract class ContentEditor<M extends OpenMark = OpenMark> extends GlyphReader {
  /** Numbers of parts with tags of which nothing is left */
  readonly lostMarks = new Set<number>();
  protected readonly openMarks: M[] = [];
  protected out = new ContentWriter();
  private content: Uint8Array = new Uint8Array(0);
  /** Up to where the content was read when something of it was kept */
  private keptUntil = 0;
  /** Where the path begins that is being made, and whether it cuts off what comes after it */
  private path: { start: number; isClip: boolean } | undefined;

  /** Give the content without what is taken out of it. */
  edit(content: Uint8Array, resources: PdfDict, matrix: Matrix): Uint8Array {
    content = tidyContent(content);
    this.out = new ContentWriter();
    this.content = content;
    this.keptUntil = 0;
    this.path = undefined;
    this.read(content, resources, matrix);

    return this.out.bytes;
  }

  protected kindOf(operator: string): OperatorKind {
    return PATHS.has(operator)
      ? "path"
      : PAINTS.has(operator)
        ? "paint"
        : SHOWS.has(operator)
          ? "text"
          : "other";
  }

  /** Keep an operator with its operands as it is. */
  protected keep(operator: string, start: number, end: number): void {
    const { out } = this;

    switch (this.kindOf(operator)) {
      case "path":
        this.path ??= { start: out.length, isClip: false };
        break;
      case "paint":
        this.path = undefined;
        break;
      default:
        if (this.path && operator.startsWith("W")) {
          this.path.isClip = true;
        }
    }

    // Something is gone that was between the two
    if (this.keptUntil !== start) {
      out.raw("\n");
    }

    out.raw(this.source(start, end));
    this.keptUntil = end;
  }

  /**
   * End the innermost mark. What is in it is in those around it as well.
   *
   * @param source Where the operator is that ends it. Without one, it is written anew
   */
  protected closeMark(source?: readonly [start: number, end: number]): M | undefined {
    const mark = this.openMarks.pop();

    if (!source) {
      this.out.raw("\n").op("EMC");
    } else if (mark?.isKept ?? true) {
      this.keep("EMC", ...source);
    }

    if (mark?.number !== undefined && mark.isEmpty && mark.isCut) {
      this.lostMarks.add(mark.number);
    }

    this.tellMark(mark?.isEmpty === false, mark?.isCut === true);

    return mark;
  }

  /** Keep in mind that something stays in the innermost mark, or that something was taken out of it. */
  protected tellMark(stays: boolean, isCut: boolean): void {
    const mark = this.openMarks.at(-1);

    if (mark) {
      mark.isEmpty &&= !stays;
      mark.isCut ||= isCut;
    }
  }

  /** Write what the path that is being made needs, which cannot be in the middle of it (8.5.2.1). */
  protected keepBeforePath(setting: Uint8Array): void {
    const { out, path } = this;
    const start = path?.start ?? out.length;
    const rest = out.bytes.slice(start);

    out.cut(start);
    out.raw("\n").raw(setting).raw("\n");

    if (path) {
      path.start = out.length;
    }

    out.raw(rest);
  }

  /** An operator as it is in the content */
  protected source(start: number, end: number): Uint8Array {
    return this.content.subarray(start, end);
  }

  /** Leave out a path instead of drawing it. If it cuts off other things, it still does. */
  protected dropPath(): void {
    const { out, path } = this;

    if (path?.isClip) {
      out.raw("\nn");
    } else if (path) {
      out.cut(path.start);
    }

    this.path = undefined;
  }

  /** Leave out a text, but go on where it ends. */
  protected dropText(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const { out, distance } = this;

    super.run(operator, operands, resources, start, end);

    if (operator === '"') {
      out.raw("\n").raw(spacingOf(operands));
    }

    if (operator === '"' || operator === "'") {
      out.raw("\n").op("T*");
    }

    this.moveText(this.distance - distance);
  }

  /** The size of the font that is set in what was kept */
  protected get keptSize(): number {
    return this.state.size;
  }

  /** Go on along the line of a text without showing anything. */
  protected moveText(distance: number): void {
    const { keptSize: size } = this;

    if (distance !== 0 && size !== 0) {
      this.out
        .raw("\n")
        .value([Math.round((-distance * 1e6) / size) / 1000])
        .op("TJ");
    }
  }
}

/**
 * Content where each operator has only its own operands in front of it. Without that, what is kept of the content could
 * have operands of something that is taken out. The same bytes if it is so already.
 */
function tidyContent(content: Uint8Array): Uint8Array {
  if (readContent(content, () => undefined)) {
    return content;
  }

  const out = new ContentWriter();

  readContent(content, (operator, operands, start, end) => {
    if (operator === "BI") {
      out.raw(content.subarray(start, end)).raw("\n");
    } else if (isOperator(operator)) {
      operands.forEach(operand => out.value(operand));
      out.op(operator);
    }
  });

  return out.bytes;
}

/** What the operator `"` sets for all texts, besides showing one (table 109). */
export const spacingOf = ([word, letter]: PdfValue[]): Uint8Array =>
  new ContentWriter().value(word).op("Tw").value(letter).op("Tc").bytes;
