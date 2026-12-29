import type { PdfStamp } from "../graphics/stamp";
import { PdfError } from "../syntax/errors";
import { PdfDict } from "../syntax/values";
import { PdfField } from "./field";
import { readFrame } from "./frame";
import { drawWidget } from "./widget-look";

/** A field for a signature. To sign it, use `@kradat/sign`. */
export class PdfSignatureField extends PdfField {
  readonly type = "signature";

  /** Signatures are more than a value, see `signature`. */
  get value(): undefined {
    return undefined;
  }

  set value(_value: undefined) {
    throw new PdfError("invalid-use", `The field "${this.name}" can only be signed`);
  }

  /** The dictionary of the signature (12.8.1), or undefined if nobody has signed. */
  get signature(): PdfDict | undefined {
    const value = this.entry("V");

    return value instanceof PdfDict && value.has("Contents") ? value : undefined;
  }

  /**
   * Show a drawing in the field, as large as the field is. Do it before the field is signed.
   *
   * @param stamp What `pdf.createStamp()` has made
   */
  setLook(stamp: PdfStamp): void {
    if (this.signature) {
      throw new PdfError("invalid-use", `The field "${this.name}" is signed already`);
    }

    for (const widget of this.node.widgets) {
      const frame = readFrame(widget);
      const { width, height } = frame;

      if (width > 0 && height > 0) {
        const look = drawWidget(this.form.objects.context, frame, canvas => {
          canvas.drawStamp(stamp, { x: 0, y: 0, width, height });
        });

        widget.set("AP", new PdfDict({ N: look }));
      }
    }
  }

  /** @internal */
  redraw(): void {
    // Its look is all that there is
  }
}
