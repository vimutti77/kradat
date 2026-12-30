import { PdfError } from "../syntax/errors";
import type { PdfDict } from "../syntax/values";
import { Flag, PdfField, textOf } from "./field";
import { onStateOf } from "./form-objects";

/** A field whose places are on or off. */
export abstract class ToggleField extends PdfField {
  /** @internal */
  abstract readonly isRound: boolean;

  /** @internal The name of the state that a place has when it is on. "Off" is the only one with a meaning */
  stateOf(widget: PdfDict): string {
    return onStateOf(widget) ?? this.usualState(widget);
  }

  /** @internal States are often only numbers, and the real values are in a list of their own (12.7.4.2.3) */
  optionOf(widget: PdfDict, index: number): string {
    const options = this.entry("Opt");

    return (Array.isArray(options) ? textOf(options[index]) : undefined) ?? this.stateOf(widget);
  }

  /** @internal The name to use if the file has none. */
  protected usualState(_widget: PdfDict): string {
    return "Yes";
  }

  /** @internal The name of the state that the field has. */
  get state(): string | undefined {
    const value = textOf(this.entry("V"));

    if (value !== undefined) {
      return value === "Off" ? undefined : value;
    }

    // Some programs only change what can be seen
    const [state] = this.node.widgets.flatMap(widget => {
      const state = widget.name("AS");

      return state !== undefined && state !== "Off" ? [state] : [];
    });

    return state;
  }

  /** @internal The values of the places, in the order of the file. */
  get states(): string[] {
    return [...new Set(this.node.widgets.map((widget, i) => this.optionOf(widget, i)))];
  }

  /** @internal */
  override get resetValue(): string | undefined {
    const state = textOf(this.entry("DV"));
    const { widgets } = this.node;
    const index = widgets.findIndex(widget => this.stateOf(widget) === state);

    return state === "Off" ? undefined : index < 0 ? state : this.optionOf(widgets[index], index);
  }

  /** @internal The first place that has the same value as one of another field. */
  sameAs(from: PdfDict, other: ToggleField): PdfDict | undefined {
    const value = other.optionOf(from, other.node.widgets.indexOf(from));

    return this.node.widgets.find((widget, i) => this.optionOf(widget, i) === value);
  }
}

/** A box that is checked or not. */
export class PdfCheckbox extends ToggleField {
  readonly type = "checkbox";
  /** @internal */
  readonly isRound = false;

  /** Whether it is checked. */
  get value(): boolean {
    return this.state !== undefined;
  }

  /** @internal Whether a text is what viewers send if it is checked. */
  isOn(text: string): boolean {
    return this.node.widgets.some((widget, i) =>
      [this.stateOf(widget), this.optionOf(widget, i)].includes(text),
    );
  }
}

/**
 * Buttons of which only one can be on. Check boxes with the same name that switch each other off
 * are the same.
 */
export class PdfRadioGroup extends ToggleField {
  readonly type = "radio";

  /** @internal */
  get isRound(): boolean {
    return this.has(Flag.radio);
  }

  /** @internal */
  protected override usualState(widget: PdfDict): string {
    return String(this.node.widgets.indexOf(widget));
  }

  /** What people can choose from, in the order of the file. Where the buttons are is in `places`. */
  get options(): ReadonlyArray<{ readonly value: string }> {
    return this.states.map(value => ({ value }));
  }

  /** The value of the button that is on. */
  get value(): string | undefined {
    const { state } = this;
    const index = this.node.widgets.findIndex(widget => this.stateOf(widget) === state);

    return index < 0 ? state : this.optionOf(this.node.widgets[index], index);
  }

  /** @internal The first button with a value. */
  buttonFor(value: string): PdfDict {
    const { widgets } = this.node;
    const widget =
      widgets.find((item, i) => this.optionOf(item, i) === value) ??
      widgets.find(item => this.stateOf(item) === value);

    if (!widget) {
      const names = this.states.map(option => `"${option}"`);

      throw new PdfError(
        "invalid-use",
        `The field "${this.name}" has no option "${value}", only ${names.join(", ")}`,
      );
    }

    return widget;
  }
}
