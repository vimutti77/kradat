import type { PdfDict } from "../syntax/values";
import { Flag, PdfField, textOf } from "./field";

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

  /** @internal Whether it shows stars. */
  get isPassword(): boolean {
    return this.has(Flag.password);
  }

  /** @internal The script that says how the value is shown (12.6.3), or an empty text. */
  scriptOf(widget: PdfDict): string {
    for (const dict of [widget, ...this.node.chain]) {
      const script = textOf(dict.dict("AA")?.dict("F")?.get("JS"));

      if (script) {
        return script;
      }
    }

    return "";
  }
}
