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

  /**
   * @internal Where the options with these texts are, which are their values or what people see. -1 for one that there
   * is not. A list can have thousands of both.
   */
  placesOf(texts: readonly string[]): number[] {
    // The first one counts, if several have the same text
    const options = [...this.options.entries()].reverse();
    const byLabel = new Map(options.map(([at, { label }]) => [label, at]));
    const byValue = new Map(options.map(([at, { value }]) => [value, at]));

    return texts.map(text => byValue.get(text) ?? byLabel.get(text) ?? -1);
  }

  /**
   * @internal Where the options are that are chosen. Those with the same value are only known apart by their numbers
   * (Table 231). Not all programs change these with the value, so they count only if they fit
   */
  get chosenPlaces(): number[] {
    const { options } = this;
    const values = new Set(this.chosen);
    const places = [...options.keys()].filter(at => values.has(options[at].value));
    const numbers = this.entry("I");
    const said = new Set(Array.isArray(numbers) ? numbers.map(item => deref(item)) : []);
    const isSaid = new Set(places.filter(at => said.has(at)).map(at => options[at].value));

    return places.every(at => isSaid.has(options[at].value))
      ? places.filter(at => said.has(at))
      : places;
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

  /** @internal What people see. */
  get shown(): string {
    const { options, value } = this;
    const [at] = value === undefined ? [] : [...this.chosenPlaces, ...this.placesOf([value])];

    return options[at]?.label ?? value ?? "";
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
}
