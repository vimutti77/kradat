import type { PdfDict } from "../syntax/values";
import { PdfField } from "./field";

/** What a file has as the text of a button in one of its places. A drawing can be shown instead of it */
export const textFor = (widget: PdfDict): string => widget.dict("MK")?.text("CA") ?? "";

/** What is written on a button in one of its places. With 1 as its `TP`, there is only the drawing (Table 189) */
export const textOn = (widget: PdfDict): string => {
  const look = widget.dict("MK");

  return look?.has("I") && look.number("TP") === 1 ? "" : textFor(widget);
};

/** A button that does something, such as sending the form. It has no value. */
export class PdfButton extends PdfField {
  readonly type = "button";

  /** Always undefined, because buttons have no value. */
  get value(): undefined {
    return undefined;
  }

  /** What is written on it. */
  get text(): string {
    const [widget = this.dict] = this.node.widgets;

    return textOn(widget);
  }
}
