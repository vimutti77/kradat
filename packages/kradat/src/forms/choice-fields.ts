import { deref } from "../syntax/values";
import { Flag, PdfField, textOf } from "./field";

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
  find(text: string): Readonly<FieldOption> | undefined {
    const { options } = this;

    return (
      options.find(({ value }) => value === text) ?? options.find(({ label }) => label === text)
    );
  }

  /** @internal The values that are chosen, in the order of the file. */
  protected get chosen(): string[] {
    const value = this.entry("V");

    return (Array.isArray(value) ? value : [value ?? null])
      .map(textOf)
      .filter(text => text !== undefined);
  }
}

/** A field that opens a list to choose one option from. */
export class PdfDropdown extends ChoiceField {
  readonly type = "dropdown";

  /** The value of the option, or the text that somebody typed if the field is `editable`. */
  get value(): string | undefined {
    return this.chosen[0];
  }

  /** Whether people can type something else than the options. */
  get editable(): boolean {
    return this.has(Flag.editable);
  }

  /** @internal What people see for a value. */
  labelOf(value: string): string {
    return this.find(value)?.label ?? value;
  }
}

/** A field that shows its options as a list, to choose one or several. */
export class PdfListBox extends ChoiceField {
  readonly type = "list";

  /** The values of the options that are chosen. */
  get value(): readonly string[] {
    return this.chosen;
  }

  /** Whether several options can be chosen. */
  get multiple(): boolean {
    return this.has(Flag.multiple);
  }

  /** @internal The options for texts, as `find()`. A list can have thousands of both. */
  findAll(texts: readonly string[]): Array<Readonly<FieldOption> | undefined> {
    // The first one counts, if several have the same text
    const options = [...this.options].reverse();
    const byLabel = new Map(options.map(option => [option.label, option]));
    const byValue = new Map(options.map(option => [option.value, option]));

    return texts.map(text => byValue.get(text) ?? byLabel.get(text));
  }
}
