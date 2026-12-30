import type { PdfDict } from "../syntax/values";
import { PdfField } from "./field";

/** What is written on a button in one of its places */
export const textOn = (widget: PdfDict): string => widget.dict("MK")?.text("CA") ?? "";

/** A button that does something, such as sending the form. It has no value. */
export class PdfButton extends PdfField {
  readonly type = "button";

  /** Always undefined, because buttons have no value. */
  get value(): undefined {
    return undefined;
  }

  /** The text on the button */
  get text(): string {
    const [widget = this.dict] = this.node.widgets;

    return textOn(widget);
  }
}
