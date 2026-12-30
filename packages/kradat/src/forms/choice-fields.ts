import { PdfError } from "../syntax/errors";
import { deref, type PdfDict, PdfString } from "../syntax/values";
import { Flag, PdfField, textOf } from "./field";
import { type Drawing, fitLine, fitList } from "./field-text";
import type { Frame } from "./frame";

export interface FieldOption {
  /** What the field has as its value if this is chosen */
  value: string;
  /** What people see */
  label: string;
}

/** A field with options to choose from. */
abstract class ChoiceField extends PdfField {
  /** What people can choose from, in the order of the file. */
  get options(): ReadonlyArray<Readonly<FieldOption>> {
    const options = this.entry("Opt");

    return (Array.isArray(options) ? options : []).map(item => {
      const option = deref(item);

      if (Array.isArray(option)) {
        const [value = "", label = value] = option.map(part => textOf(part) ?? "");

        return { value, label };
      }

      const value = textOf(option) ?? "";

      return { value, label: value };
    });
  }

  /** @internal The option for a text, which is its value or what people see. */
  protected find(text: string): Readonly<FieldOption> | undefined {
    const { options } = this;

    return (
      options.find(({ value }) => value === text) ?? options.find(({ label }) => label === text)
    );
  }

  /** @internal The options for texts. A list can have thousands of both. */
  protected findAll(texts: readonly string[]): Array<Readonly<FieldOption> | undefined> {
    // The first one counts, if several have the same text
    const options = [...this.options].reverse();
    const byLabel = new Map(options.map(option => [option.label, option]));
    const byValue = new Map(options.map(option => [option.value, option]));

    return texts.map(text => byValue.get(text) ?? byLabel.get(text));
  }

  /** @internal */
  protected unknown(text: string): PdfError {
    const names = this.options.map(({ value }) => `"${value}"`);

    return new PdfError(
      "invalid-use",
      `The field "${this.name}" has no option "${text}", only ${names.join(", ") || "none at all"}`,
    );
  }

  /** @internal The values that are chosen, in the order of the file. */
  protected get chosen(): string[] {
    const value = this.entry("V");

    return (Array.isArray(value) ? value : [value ?? null])
      .map(textOf)
      .filter(text => text !== undefined);
  }

  /** @internal Viewers find options with the same value apart by their numbers (Table 231) */
  protected setNumbers(chosen: readonly string[]): void {
    const values = new Set(chosen);
    const numbers = this.options.flatMap(({ value }, i) => (values.has(value) ? [i] : []));

    this.dict.set("I", numbers.length > 0 ? numbers : undefined);
  }
}

/** A field that opens a list to choose one option from. */
export class PdfDropdown extends ChoiceField {
  readonly type = "dropdown";

  /** The value of the option, or the text that somebody typed if the field is `editable`. */
  get value(): string | undefined {
    return this.chosen[0];
  }

  set value(text: string | undefined) {
    this.prepare(text)();
  }

  /** @internal See `prepareValue()` */
  prepare(text: string | undefined): () => void {
    const option = text === undefined ? undefined : this.find(text);

    // Files can have a value that is none of the options. It can be written back
    if (text !== undefined && !option && !this.editable && text !== this.value) {
      throw this.unknown(text);
    }

    const value = option?.value ?? text;

    this.checkThere();

    if (text !== undefined && text === this.value && this.isOnlyInFile(this.labelOf(text))) {
      return () => {};
    }

    const write = this.prepareWrite(
      value === undefined ? undefined : PdfString.ofText(value),
      this.contentFor(value),
    );

    return () => {
      write();
      this.setNumbers(value === undefined ? [] : [value]);
    };
  }

  /** Whether people can type something else than the options. */
  get editable(): boolean {
    return this.has(Flag.editable);
  }

  /** @internal */
  redraw(): void {
    const value = this.entry("V");

    this.prepareWrite(value, this.contentFor(this.value))();
  }

  /** @internal */
  drawAt(widget: PdfDict): void {
    this.prepareDrawing(this.contentFor(this.value), { widgets: [widget] })();
  }

  private labelOf(value: string): string {
    return this.find(value)?.label ?? value;
  }

  private contentFor(value: string | undefined) {
    const { context } = this.form.objects;
    const text = value === undefined ? "" : this.labelOf(value);

    return (frame: Frame, widget: PdfDict): Drawing =>
      fitLine(text, frame, this.lookFor(text, widget), context);
  }
}

/** A field that shows its options as a list, to choose one or several. */
export class PdfListBox extends ChoiceField {
  readonly type = "list";

  /** The values of the options that are chosen. */
  get value(): readonly string[] {
    return this.chosen;
  }

  set value(value: string | readonly string[] | undefined) {
    this.prepare(value)();
  }

  /** @internal See `prepareValue()` */
  prepare(value: string | readonly string[] | undefined): () => void {
    // Without TypeScript, it can be anything, and then no option is called like that
    const texts: readonly string[] =
      value === undefined ? [] : Array.isArray(value) ? value : [value as string];

    const before = this.chosen;
    const isSame = texts.length === before.length && texts.every((text, i) => text === before[i]);

    // Files can have more, which can be written back
    if (!isSame && texts.length > 1 && !this.multiple) {
      throw new PdfError("invalid-use", `The field "${this.name}" can have only one option`);
    }

    const old = new Set(before);
    const chosen = this.findAll(texts).map((option, i) => {
      // As in a dropdown
      if (!option && !old.has(texts[i])) {
        throw this.unknown(texts[i]);
      }

      return option?.value ?? texts[i];
    });
    const values = chosen.map(text => PdfString.ofText(text));

    this.checkThere();

    if (isSame && this.isOnlyInFile(this.options.map(({ label }) => label).join(""))) {
      return () => {};
    }

    const write = this.prepareWrite(
      values.length > 1 ? values : values[0],
      this.contentFor(chosen),
    );

    return () => {
      write();
      this.setNumbers(chosen);
    };
  }

  /** Whether several options can be chosen. */
  get multiple(): boolean {
    return this.has(Flag.multiple);
  }

  /** @internal */
  redraw(): void {
    const value = this.entry("V");

    this.prepareWrite(value, this.contentFor(this.chosen))();
  }

  /** @internal */
  drawAt(widget: PdfDict): void {
    this.prepareDrawing(this.contentFor(this.chosen), { widgets: [widget] })();
  }

  private contentFor(chosen: readonly string[]) {
    const { context } = this.form.objects;
    const values = new Set(chosen);
    const options = this.options.map(({ value, label }) => ({
      label,
      isChosen: values.has(value),
    }));
    const text = options.map(({ label }) => label).join("");
    const top = this.entry("TI");

    return (frame: Frame, widget: PdfDict): Drawing =>
      fitList(
        options,
        typeof top === "number" ? Math.max(0, top) : 0,
        frame,
        this.lookFor(text, widget),
        context,
      );
  }
}
