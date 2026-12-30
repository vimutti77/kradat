import { PdfError } from "../syntax/errors";
import { type PdfDict, PdfString } from "../syntax/values";
import { Flag, PdfField, textOf } from "./field";
import { type Drawing, fitCells, fitLine, fitLines } from "./field-text";
import type { Frame } from "./frame";
import { formatNumber, plainNumber } from "./number-format";

/** A field for text. */
export class PdfTextField extends PdfField {
  readonly type = "text";

  /**
   * The text that is filled in. Empty if there is none. If the form shows it as a number, viewers
   * calculate with it, so that `1,234.50` becomes `1234.50`.
   */
  get value(): string {
    return textOf(this.entry("V")) ?? "";
  }

  set value(value: string) {
    this.prepare(value)();
  }

  /** @internal See `prepareValue()` */
  prepare(value: string): () => void {
    const { maxLength } = this;

    if (typeof value !== "string") {
      throw new PdfError("invalid-use", `The value of the field "${this.name}" has to be a text`);
    }

    const text = this.toStored(value);
    const isSame = value === this.value;

    // Files can have a longer one, which can be written back
    if (!isSame && maxLength !== undefined && Array.from(text).length > maxLength) {
      throw new PdfError(
        "invalid-use",
        `The field "${this.name}" has room for ${maxLength} characters, not ${Array.from(text).length}`,
      );
    }

    return () => {
      this.checkThere();

      if (isSame && !this.has(Flag.password) && this.isOnlyInFile(text)) {
        return;
      }

      this.write(text === "" ? undefined : PdfString.ofText(text), this.contentFor(text));
    };
  }

  /** Whether it can have several lines. */
  get multiline(): boolean {
    return this.has(Flag.multiline);
  }

  /** How many characters it can have. Undefined for any number. */
  get maxLength(): number | undefined {
    const length = this.entry("MaxLen");

    return typeof length === "number" && length > 0 ? length : undefined;
  }

  /** Whether there is a cell for each character. */
  get comb(): boolean {
    return (
      this.has(Flag.comb) &&
      !this.has(Flag.multiline) &&
      !this.has(Flag.password) &&
      this.maxLength !== undefined
    );
  }

  /** @internal */
  redraw(): void {
    const value = this.entry("V");

    this.write(value, this.contentFor(this.value));
  }

  /** @internal */
  drawAt(widget: PdfDict): void {
    this.draw(this.contentFor(this.value), { widgets: [widget] });
  }

  private toStored(value: string): string {
    const { chain, widgets } = this.node;

    if (this.has(Flag.password)) {
      return value;
    }

    for (const widget of [...widgets, chain[0]]) {
      const number = plainNumber(value, this.scriptOf(widget));

      if (number !== undefined) {
        return number;
      }
    }

    return value;
  }

  private contentFor(text: string) {
    const { context } = this.form.objects;

    return (frame: Frame, widget: PdfDict): Drawing => {
      const { text: shown, isRed } = this.has(Flag.password)
        ? { text: "*".repeat(Array.from(text).length), isRed: false }
        : (formatNumber(text, this.scriptOf(widget)) ?? { text, isRed: false });
      const look = this.lookFor(shown, widget);

      if (isRed) {
        look.color = { rgb: [1, 0, 0] };
      }

      return this.comb
        ? fitCells(shown, this.maxLength ?? 1, frame, look, context)
        : this.multiline
          ? fitLines(shown, frame, look, context)
          : fitLine(shown, frame, look, context);
    };
  }

  /** The script that says how the value is shown (12.6.3), or an empty text. */
  private scriptOf(widget: PdfDict): string {
    for (const dict of [widget, ...this.node.chain]) {
      const script = textOf(dict.dict("AA")?.dict("F")?.get("JS"));

      if (script) {
        return script;
      }
    }

    return "";
  }
}
