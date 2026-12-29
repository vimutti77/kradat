/** What went wrong. */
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
  /** A tag for screen readers is where it cannot be, such as a cell outside of a row */
  | "tags"
  /** The call is not possible in this state, or with these arguments */
  | "invalid-use";

export interface PdfErrorOptions extends ErrorOptions {
  /** The letters that the error is about */
  text?: string;
}

/** Every error that kradat throws on purpose. */
export class PdfError extends Error {
  override readonly name = "PdfError";
  /** The letters that `missing-glyph` and `unsupported` are about, each of them once */
  readonly text: string | undefined;

  /** @param message What is wrong, for developers */
  constructor(
    readonly code: PdfErrorCode,
    message: string,
    { text, ...options }: PdfErrorOptions = {},
  ) {
    super(message, options);
    this.text = text;
  }
}

/**
 * Mistakes are to be found during development, and must not stop what people use. Many servers do
 * not say what they are, so only those count as development that say so.
 */
export function isDevelopment(): boolean {
  try {
    // Bundlers for browsers look for exactly this, and put the value there
    return ["development", "test"].includes(process.env.NODE_ENV ?? "");
  } catch {
    // Browsers have no `process`
    return false;
  }
}
