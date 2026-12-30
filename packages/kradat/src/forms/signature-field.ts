import { PdfError } from "../syntax/errors";
import { PdfDict } from "../syntax/values";
import { PdfField } from "./field";

/** A field for a signature. To sign it, use `sign()`. */
export class PdfSignatureField extends PdfField {
  readonly type = "signature";

  /** Signatures are more than a value, see `isSigned` and `checkSignatures()`. */
  get value(): undefined {
    return undefined;
  }

  set value(_value: undefined) {
    throw new PdfError("invalid-use", `The field "${this.name}" can only be signed`);
  }

  /** Whether somebody has signed in it. `checkSignatures()` says who, and if the signature is good. */
  get isSigned(): boolean {
    return this.signature !== undefined;
  }

  /** @internal The dictionary of the signature (12.8.1), or undefined if nobody has signed. */
  get signature(): PdfDict | undefined {
    const value = this.entry("V");

    return value instanceof PdfDict && value.has("Contents") ? value : undefined;
  }

  /** @internal */
  redraw(): void {
    // Its look is all that there is
  }

  /** @internal */
  drawAt(): void {
    // It has no other places
  }
}
