import { PdfDict } from "../syntax/values";
import { PdfField } from "./field";

/** A signature field. To sign in it, use `sign()`. */
export class PdfSignatureField extends PdfField {
  readonly type = "signature";

  /** Signatures are more than a value, see `isSigned` and `checkSignatures()`. */
  get value(): undefined {
    return undefined;
  }

  /**
   * Whether somebody signed in this field. To find out who signed, and whether the signature is
   * valid, use `checkSignatures()`.
   */
  get isSigned(): boolean {
    return this.signature !== undefined;
  }

  /** @internal The dictionary of the signature (12.8.1), or undefined if nobody has signed. */
  get signature(): PdfDict | undefined {
    const value = this.entry("V");

    return value instanceof PdfDict && value.has("Contents") ? value : undefined;
  }
}
