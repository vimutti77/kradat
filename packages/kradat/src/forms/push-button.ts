import { PdfError } from "../syntax/errors";
import { canSet } from "../syntax/options";
import { PdfDict, type PdfRef, PdfString, type PdfValue } from "../syntax/values";
import { PdfField } from "./field";
import { fitLine, USUAL } from "./field-text";

const textOn = (widget: PdfDict): string => widget.dict("MK")?.text("CA") ?? "";

/** A button that does something, such as sending the form. It has no value. */
export class PdfButton extends PdfField {
  readonly type = "button";

  /** Always undefined, because buttons have no value. */
  get value(): undefined {
    return undefined;
  }

  set value(_value: undefined) {
    throw new PdfError("invalid-use", `The field "${this.name}" cannot have a value`);
  }

  /**
   * What is written on it. Setting it takes away a picture. If screen readers say the same as is written there, they go on to
   * do so: the `label` changes too
   */
  get text(): string {
    const [widget = this.dict] = this.node.widgets;

    return textOn(widget);
  }

  set text(text: string) {
    if (!canSet(text, "text", "text of a button", this.form.objects.context)) {
      return;
    }

    const isSame = this.label === this.text;

    this.checkThere();
    this.drawText(this.node.widgets, text);

    if (isSame) {
      this.label = text || undefined;
    }
  }

  /** @internal */
  redraw(): void {
    // The others can show more than what the file says about them
    this.drawText(this.node.widgets.filter(widget => !widget.dict("AP")));
  }

  /** @internal */
  drawAt(widget: PdfDict): void {
    // It has a picture otherwise
    if (!widget.dict("AP")) {
      this.drawText([widget]);
    }
  }

  /** @internal */
  override restyle(): void {
    this.redraw();
    this.drawText(this.node.widgets.filter(textOn));
  }

  private drawText(widgets: readonly PdfDict[], text?: string): void {
    const { context } = this.form.objects;

    this.prepareDrawing(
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
    )();
  }
}

/** Say that a button shows a picture, for programs that draw it themselves (Table 189). */
export const showPicture = (widget: PdfDict, picture: PdfRef | undefined): void =>
  setOn(widget, { I: picture, TP: 1 });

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
