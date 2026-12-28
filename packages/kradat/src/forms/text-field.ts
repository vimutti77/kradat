import { PdfError } from "../syntax/errors";
import { type PdfDict, PdfString } from "../syntax/values";
import { Flag, PdfField, textOf } from "./field";
import { type Drawing, fitCells, fitLine, fitLines } from "./field-text";
import type { Frame } from "./frame";

/** A field for text. */
export class PdfTextField extends PdfField {
  readonly type = "text";

  get value(): string {
    return textOf(this.entry("V")) ?? "";
  }

  set value(text: string) {
    const { maxLength } = this;

    if (typeof text !== "string") {
      throw new PdfError("invalid-use", `The value of the field "${this.name}" has to be a text`);
    }

    if (maxLength !== undefined && Array.from(text).length > maxLength) {
      throw new PdfError(
        "invalid-use",
        `The field "${this.name}" has room for ${maxLength} characters, not ${Array.from(text).length}`,
      );
    }

    this.write(text === "" ? undefined : PdfString.ofText(text), this.contentFor(text));
  }

  get multiline(): boolean {
    return this.has(Flag.multiline);
  }

  /** How many characters it can have. */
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

  redraw(): void {
    const value = this.entry("V");

    this.write(value, this.contentFor(this.value));
  }

  private contentFor(text: string) {
    const { plugins } = this.form.objects.context;
    const shown = this.has(Flag.password) ? "*".repeat(Array.from(text).length) : text;

    return (frame: Frame, widget: PdfDict): Drawing => {
      const look = this.lookFor(shown, widget);

      return this.comb
        ? fitCells(shown, this.maxLength ?? 1, frame, look, plugins)
        : this.multiline
          ? fitLines(shown, frame, look, plugins)
          : fitLine(shown, frame, look, plugins);
    };
  }
}
