/** What callers can leave out. It often comes from data, or from apps without TypeScript. */

import { isDevelopment, PdfError, type Reporter, reportValue, whatIs } from "./errors";

/** Options in which a text belongs, which can also be empty. In all others, that is no value */
const TEXTS: ReadonlySet<string> = new Set([
  ...["alt", "author", "contact", "contents", "description", "label", "language"],
  ...["location", "outcome", "ownerPassword", "password", "prefix", "reason", "text"],
  ...["userPassword", "value"],
]);

/**
 * The name that an option has now, if it had this one in version 0.3. It would do nothing without a word, because
 * TypeScript does not look at options that come in a variable. Version 1.0 does not need this anymore.
 */
const newNameOf = (name: string): string | undefined =>
  name === "size" ? "fontSize" : name === "bookmarks" ? "keepBookmarks" : undefined;

/**
 * What a caller gave, without what is no value. Only `undefined` says that something is not given: with `null` or
 * an empty text, somebody meant something, and it is not there.
 *
 * @param special An option of these for which something else counts: `null` is something as well, or an empty text is
 *   wrong, although other options with its name are texts. Or the function has an option with a name that others
 *   had in version 0.3
 */
export function optionsOf<T extends object>(
  given: T | undefined,
  reporter: Reporter,
  special: { [name in keyof T]?: "nullable" | "no text" | "not renamed" } = {},
): T {
  if (given === undefined) {
    return {} as T;
  }

  if (given === null || typeof given !== "object") {
    reportValue(
      reporter,
      `The options have to be an object, and cannot be ${whatIs(given)}`,
      ". It is as without them",
    );

    return {} as T;
  }

  let options = given;

  for (const name in given) {
    const value: unknown = given[name];
    const newName = newNameOf(name);

    if (newName !== undefined && value !== undefined && special[name] !== "not renamed") {
      reportValue(reporter, `"${name}" is called "${newName}" now`, ". It does nothing");
    }

    // This runs for each call, so what is right costs as little as it can
    if (value !== null && value !== "") {
      continue;
    }

    const kind = special[name] ?? (TEXTS.has(name) ? "text" : "no text");

    if (value === null ? kind === "nullable" : kind !== "no text") {
      continue;
    }

    reportValue(
      reporter,
      `"${name}" cannot be ${value === null ? "null" : "an empty text"}. Only undefined means that it is not given`,
      ". It is as without it",
    );
    options = { ...options, [name]: undefined };
  }

  return options;
}

/** A list that a function needs. Empty if it is none, such as `null` from data. */
export function listFrom<T>(given: readonly T[], name: string, reporter: Reporter): readonly T[] {
  if (Array.isArray(given)) {
    return given;
  }

  reportValue(
    reporter,
    `The ${name} have to be a list, and cannot be ${whatIs(given)}`,
    ". There are none",
  );

  return [];
}

/** A text that a function needs. Empty if it is none. */
export function textFrom(given: string, name: string, reporter: Reporter): string {
  if (typeof given === "string") {
    return given;
  }

  reportValue(
    reporter,
    `The ${name} has to be a text, and cannot be ${whatIs(given)}`,
    ". It is empty instead",
  );

  return "";
}

/**
 * Whether a property can have this value. If not, that is told, and the property has to stay as it was.
 *
 * @param kind What it is, or `any` for everything that is something
 */
export function canSet(
  given: unknown,
  kind: "text" | "text or nothing" | "any",
  name: string,
  reporter: Reporter,
): boolean {
  const isRight =
    kind === "any"
      ? given !== null && given !== ""
      : typeof given === "string" || (kind === "text or nothing" && given === undefined);

  if (!isRight) {
    reportValue(reporter, `The ${name} cannot be ${whatIs(given)}`, ". It stays as it was");
  }

  return isRight;
}

/** Make sure that there is what a function needs, and has nothing else to go on with. */
export function needKind(
  given: unknown,
  kind: "text" | "list" | "object" | "function",
  name: string,
): void {
  const isRight =
    kind === "list"
      ? Array.isArray(given)
      : kind === "text"
        ? typeof given === "string"
        : typeof given === kind && given !== null;

  if (!isRight) {
    throw new PdfError(
      "invalid-use",
      `The ${name} has to be ${kind === "object" ? "an" : "a"} ${kind}, and cannot be ${whatIs(given)}`,
    );
  }
}

/** The same where nobody may go on without a value: something would be less safe than it seems, or gone for good. */
export const strictOptionsOf = <T extends object>(given: T | undefined): T =>
  optionsOf(given, STRICT);

const STRICT: Reporter = {
  report(error) {
    throw error;
  },
};

interface Listeners {
  onError?: (error: PdfError) => void;
  onWarning?: (warning: PdfError) => void;
}

/** Who hears of what is wrong, while there is no document that knows it. It is the same as with one. */
export const reporterOf = (listeners?: Listeners): Reporter => ({
  report(error, _, outcome = "") {
    if (listeners?.onError) {
      listeners.onError(error);
    } else if (isDevelopment()) {
      throw error;
    } else if (listeners?.onWarning) {
      listeners.onWarning(error);
    } else {
      console.warn(`kradat: ${error.message}${outcome}`);
    }
  },
});
