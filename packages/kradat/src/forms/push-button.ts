import type { PdfStamp } from "../graphics/stamp";
import { PdfError } from "../syntax/errors";
import { PdfDict, PdfString, type PdfValue } from "../syntax/values";
import { type ButtonAction, writeAction } from "./button-action";
import { type FieldStyle, PdfField } from "./field";
import { fitLine, USUAL } from "./field-text";
import { drawFrame } from "./frame";
import { setLook } from "./widget-look";

const textOn = (widget: PdfDict): string => widget.dict("MK")?.text("CA") ?? "";

/** A button that does something, such as sending the form. It has no value. */
export class PdfPushButton extends PdfField {
  readonly type = "button";

  /** Always undefined, because buttons have no value. */
  get value(): undefined {
    return undefined;
  }

  set value(_value: undefined) {
    throw new PdfError("invalid-use", `The field "${this.name}" cannot have a value`);
  }

  /** What is written on it. Setting it takes away a picture. */
  get text(): string {
    const [widget = this.dict] = this.node.widgets;

    return textOn(widget);
  }

  set text(text: string) {
    this.drawText(this.node.widgets, text);
  }

  /**
   * Change what happens when somebody presses it.
   *
   * @param action Such as `{ SubmitForm: "https://…" }` or `"Print"`. With undefined, nothing happens
   */
  setAction(action: ButtonAction | undefined): void {
    const entry = action && writeAction(action, this.form.objects.context.objects);

    this.form.change();

    for (const widget of this.node.widgets) {
      widget.set("A", entry);
    }
  }

  /**
   * Show a drawing on the button instead of its text.
   *
   * @param stamp What `pdf.createStamp()` has made. It becomes as large as the button
   */
  setLook(stamp: PdfStamp): void {
    this.form.change();

    for (const widget of this.node.widgets) {
      const look = setLook(this.form.objects.context, widget, stamp, drawFrame);

      // Only a picture, for programs that draw the button themselves (Table 189)
      setOn(widget, { I: look, TP: 1 });
    }
  }

  override setStyle(style: FieldStyle): void {
    super.setStyle(style);
    this.drawText(this.node.widgets.filter(textOn));
  }

  /** @internal */
  redraw(): void {
    // The others can show more than what the file says about them
    this.drawText(this.node.widgets.filter(widget => !widget.dict("AP")));
  }

  private drawText(widgets: readonly PdfDict[], text?: string): void {
    const { context } = this.form.objects;

    this.draw(
      (frame, widget) => {
        const shown = text ?? textOn(widget);

        // Viewers always write it in the middle
        const look = { ...this.lookFor(shown, widget), align: "center" } as const;

        // As large as possible would be a different size on every button
        return fitLine(shown, frame, look, context, USUAL);
      },
      {
        widgets,
        change: () => {
          for (const widget of text === undefined ? [] : widgets) {
            setOn(widget, { CA: text ? PdfString.ofText(text) : undefined });
          }
        },
      },
    );
  }
}

/** Set what is on a button, which is then the same in all of its states. */
function setOn(widget: PdfDict, entries: { CA?: PdfString; I?: PdfValue; TP?: number }): void {
  const look = widget.dict("MK") ?? new PdfDict();

  for (const key of ["CA", "RC", "AC", "I", "RI", "IX", "TP"]) {
    look.delete(key);
  }

  for (const [key, value] of Object.entries(entries)) {
    look.set(key, value);
  }

  widget.set("MK", look);
}
