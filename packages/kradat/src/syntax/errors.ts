export type PdfErrorCode =
  /** The bytes are not a PDF, or too damaged to open */
  | "invalid-file"
  /** The document needs a password, or the given one is wrong */
  | "password"
  /** The document uses something kradat cannot handle */
  | "unsupported"
  /** A stream decodes to more bytes than allowed */
  | "too-large"
  /** An object of one document was put into another */
  | "foreign-object"
  /** The fonts do not have all characters of a text */
  | "missing-glyph"
  /** A server did not answer, or not as it should */
  | "network"
  /** The document has something that the standard it follows does not allow */
  | "standard"
  /** The call is not possible in this state, or with these arguments */
  | "invalid-use";

/** Every error that kradat throws on purpose. */
export class PdfError extends Error {
  override readonly name = "PdfError";

  constructor(
    readonly code: PdfErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
