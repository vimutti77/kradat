import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName } from "../syntax/values";
import { Flag, PdfField, textOf } from "./field";
import { readFrame } from "./frame";
import { drawButton, type MarkLook, markOfCode } from "./marks";
import { drawWidget } from "./widget-look";

/** A field whose places are on or off. */
abstract class ToggleField extends PdfField {
  /** @internal */
  protected abstract readonly isRound: boolean;

  /** @internal The name of the state that a place has when it is on. "Off" is the only one with a meaning */
  protected stateOf(widget: PdfDict): string {
    const states = widget.dict("AP")?.dict("N")?.keys() ?? [];
    const current = widget.name("AS");
    const other = states.find(state => state !== "Off");

    return (
      other ?? (current !== undefined && current !== "Off" ? current : this.usualState(widget))
    );
  }

  /** @internal States are often only numbers, and the real values are in a list of their own (12.7.4.2.3) */
  protected optionOf(widget: PdfDict, index: number): string {
    const options = this.entry("Opt");

    return (Array.isArray(options) ? textOf(options[index]) : undefined) ?? this.stateOf(widget);
  }

  /** @internal The name to use if the file has none. */
  protected usualState(_widget: PdfDict): string {
    return "Yes";
  }

  /** @internal The name of the state that the field has. */
  protected get state(): string | undefined {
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

  /** @internal Switch on the places with a state, and all others off. */
  protected setState(state: string | undefined): void {
    this.form.change();
    this.dict.set("V", PdfName.of(state ?? "Off"));

    for (const widget of this.node.widgets) {
      const own = this.stateOf(widget);

      this.drawStates(widget, own);
      widget.set("AS", PdfName.of(own === state ? own : "Off"));
    }
  }

  /** @internal */
  redraw(): void {
    this.setState(this.state);
  }

  /** Draw both states, if the file does not have them. */
  private drawStates(widget: PdfDict, state: string): void {
    const looks = widget.dict("AP")?.dict("N");
    const colors = widget.dict("MK");
    // Files of TCPDF have only the mark there, and leave the box around it to the viewer
    const lacksFrame =
      this.form.isOutdated &&
      !looks?.stream("Off") &&
      (colors?.has("BC") === true || colors?.has("BG") === true);

    if (looks?.stream(state) && !lacksFrame) {
      return;
    }

    const { objects } = this.form;
    const frame = readFrame(widget);

    if (frame.width <= 0 || frame.height <= 0) {
      return;
    }

    const chain = widget === this.dict ? this.node.chain : [widget, ...this.node.chain];
    const { color, size } = objects.textStyleOf(chain);
    const code = colors?.text("CA");
    const look: MarkLook = {
      style: markOfCode(code) ?? (this.isRound ? "circle" : "check"),
      color,
      size,
      isRound: this.isRound,
    };
    const draw = (isOn: boolean) =>
      drawWidget(objects.context, frame, stamp => {
        drawButton(stamp, frame, look, isOn);
      });

    widget.set(
      "AP",
      new PdfDict({
        N: new PdfDict({ [state]: draw(true), Off: looks?.stream("Off") ?? draw(false) }),
      }),
    );
  }
}

/** A box that is checked or not. */
export class PdfCheckbox extends ToggleField {
  readonly type = "checkbox";
  protected readonly isRound = false;

  /** Whether it is checked. */
  get value(): boolean {
    return this.state !== undefined;
  }

  set value(isOn: boolean) {
    const [widget = this.dict] = this.node.widgets;

    this.setState(isOn ? this.stateOf(widget) : undefined);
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
  protected get isRound(): boolean {
    return this.has(Flag.radio);
  }

  /** @internal */
  protected override usualState(widget: PdfDict): string {
    return String(this.node.widgets.indexOf(widget));
  }

  /** The values of the buttons, in the order of the file. */
  get options(): string[] {
    return [...new Set(this.node.widgets.map((widget, i) => this.optionOf(widget, i)))];
  }

  /** The value of the button that is on. */
  get value(): string | undefined {
    const { state } = this;
    const index = this.node.widgets.findIndex(widget => this.stateOf(widget) === state);

    return index < 0 ? state : this.optionOf(this.node.widgets[index], index);
  }

  set value(value: string | undefined) {
    if (value === undefined) {
      this.setState(undefined);

      return;
    }

    const { widgets } = this.node;
    const widget =
      widgets.find((item, i) => this.optionOf(item, i) === value) ??
      widgets.find(item => this.stateOf(item) === value);

    if (!widget) {
      const names = this.options.map(option => `"${option}"`);

      throw new PdfError(
        "invalid-use",
        `The field "${this.name}" has no option "${value}", only ${names.join(", ")}`,
      );
    }

    this.setState(this.stateOf(widget));
  }
}
