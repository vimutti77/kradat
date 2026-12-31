/** The code of an error, which tells you what went wrong */
export type PdfErrorCode =
  /**
   * The bytes are not a file of this type, such as a PDF, a font or an image, or are too damaged to
   * read
   */
  | "invalid-file"
  /** The document or the .p12 file needs a password, or the password is wrong */
  | "password"
  /** Kradat, the platform or the PDF format does not support this */
  | "unsupported"
  /** Something is larger than allowed, such as the unpacked data of a small file */
  | "too-large"
  /** A page, a field or something else belongs to another document, or an area to another page */
  | "foreign-object"
  /** The fonts do not have all characters of a text */
  | "missing-glyph"
  /** A server did not answer, or not as expected */
  | "network"
  /** The document contains something that its target standard does not allow */
  | "standard"
  /** A tag for screen readers is in the wrong place, such as a cell outside of a row */
  | "tags"
  /** The call is not possible in this state, or with these arguments */
  | "invalid-use";

export interface PdfErrorOptions extends ErrorOptions {
  /** The letters that the error is about. Without it, the error is not about letters */
  text?: string;
}

/** Every error that Kradat throws on purpose */
export class PdfError extends Error {
  override readonly name = "PdfError";
  /** The letters that a `missing-glyph` or `unsupported` error is about, each of them once */
  readonly text: string | undefined;

  /** @param message A description of the problem, for developers */
  constructor(
    readonly code: PdfErrorCode,
    message: string,
    { text, ...options }: PdfErrorOptions = {},
  ) {
    super(message, options);
    this.text = text;
  }
}

/** Who hears of something that is not as it should be, and decides whether to stop */
export interface Reporter {
  /**
   * @param about What the console hears of only once
   * @param outcome What it hears besides, about how it went on
   */
  report(error: PdfError, about: readonly string[], outcome?: string): void;
}

/** Tell about a value that cannot be, and has another one in its place if that is no reason to stop. */
export function reportValue(reporter: Reporter, message: string, outcome: string): void {
  reporter.report(new PdfError("invalid-use", message), [message], outcome);
}

/** What a caller gave, for a message. Without TypeScript, it can be anything, also an object that has no text. */
export const whatIs = (given: unknown): string =>
  given === undefined || given === null
    ? String(given)
    : typeof given === "string"
      ? `"${given}"`
      : `of the type ${typeof given}`;

/** The same with all that is in it, such as the parts of a color, if there is a short way to write that. */
export function inFull(given: unknown): string {
  try {
    const text: string | undefined = JSON.stringify(given);

    if (text !== undefined && text.length <= MAX_WRITTEN) {
      return text;
    }
  } catch {
    // It contains itself, such as a page, or is a bigint
  }

  return given === undefined ? "undefined" : `a value ${whatIs(given)}`;
}

/** So that a message does not have all bytes of a file */
const MAX_WRITTEN = 100;

/** All words that an option can be. As a record, so that TypeScript asks for a new one here too. */
export type Words<T extends string> = Readonly<Record<T, unknown>>;

const isWord = <T extends string>(words: Words<T>, word: unknown): word is T =>
  typeof word === "string" && Object.hasOwn(words, word);

function notAWord(
  words: Words<string>,
  word: unknown,
  name: string,
  others: readonly string[] = [],
): string {
  const known = [...Object.keys(words).map(item => `"${item}"`), ...others];

  return `The ${name} cannot be ${whatIs(word)}, only ${known.join(", ")}`;
}

/**
 * A word that an option can be. Undefined for others, so that it is as if nobody had said anything.
 *
 * @param name What it is for, such as "cap of a line"
 */
export function wordOf<T extends string>(
  words: Words<T>,
  word: T | undefined,
  name: string,
  reporter: Reporter,
  outcome = ". Kradat ignores it",
): T | undefined {
  if (word === undefined || isWord(words, word)) {
    return word;
  }

  reportValue(reporter, notAWord(words, word, name), outcome);

  return undefined;
}

/** The same for what `false` turns off. */
export function wordOrFalseOf<T extends string>(
  words: Words<T>,
  word: T | false | undefined,
  name: string,
  reporter: Reporter,
  outcome = ". Kradat ignores it",
): T | false | undefined {
  if (word === undefined || word === false || isWord(words, word)) {
    return word;
  }

  reportValue(reporter, notAWord(words, word, name, ["false"]), outcome);

  return undefined;
}

/**
 * The same as `wordOf()` where nobody may go on with something else, because the file would not be protected, or
 * something would be gone for good.
 */
export function needWord<T extends string>(
  words: Words<T>,
  word: T,
  name: string,
  others: readonly string[] = [],
): T {
  if (!isWord(words, word)) {
    throw new PdfError("invalid-use", notAWord(words, word, name, others));
  }

  return word;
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
