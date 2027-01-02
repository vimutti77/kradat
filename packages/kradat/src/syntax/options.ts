/** What callers can leave out. It often comes from data, or from apps without TypeScript. */

import { isDevelopment, PdfError, type Reporter, reportValue, whatIs } from "./errors";

/** Options in which a text belongs, which can also be empty. In all others, that is no value */
const TEXTS: ReadonlySet<string> = new Set([
  ...["alt", "author", "contact", "contents", "description", "label", "language"],
  ...["location", "outcome", "ownerPassword", "password", "prefix", "reason", "text"],
  ...["userPassword", "value"],
]);

/** Options in which nothing else belongs. Those that are not here can be something else, or have a check of their own */
const ONLY_TEXTS: ReadonlySet<string> = new Set([
  ...["alt", "author", "contact", "contents", "description", "label", "language"],
  ...["location", "mimeType", "outcome", "password", "reason"],
]);

/** Options that can be a number, and never a text. What uses them says why one of them cannot be */
const NUMBERS: ReadonlySet<string> = new Set([
  ...["angle", "at", "bottom", "colSpan", "dashOffset", "face", "height", "left", "letterSpacing"],
  ...["lineHeight", "maxLength", "maxLines", "maxPixels", "maxSize", "minHeight", "miterLimit"],
  ...["opacity", "padding", "radius", "right", "rise", "rotate", "rotation", "rowSpan", "scale"],
  ...["strokeWidth", "top", "width", "x", "y", "zoom"],
]);

/**
 * Lists, functions and objects. What tells more about a text itself is not here, such as `link`: what uses it says
 * why a text cannot be one
 */
const OBJECTS: ReadonlySet<string> = new Set([
  ...["before", "columns", "createShaper", "created", "dash", "date", "draw", "features"],
  ...["fetch", "fields", "findWords", "focus", "fonts", "foot", "footStyle", "head", "headStyle"],
  ...["imageDecoder", "layers", "mask", "modified", "onError", "onWarning"],
  ...["outline", "page", "pages", "permissions", "plugins", "script", "transform"],
  ...["trustedCertificates", "words"],
]);

/**
 * Options that are never a text. In JavaScript, a wrong one does not show: `"false"` is true, and `"20" + 5` is
 * `"205"`. `missing.test.ts` finds what is not here
 */
const NO_TEXTS: ReadonlySet<string> = new Set([
  ...NUMBERS,
  ...OBJECTS,
  // True or false
  ...["accessibility", "annotate", "assemble", "autoTag", "baseline", "bold", "comb"],
  ...["continuePageLabels", "copy", "detectColumns", "editable", "ellipsis", "fillForms", "hollow"],
  ...["incremental", "isolate", "italic", "keepBookmarks", "keepOriginal", "keepOutputIntents"],
  ...["keepPageLabels", "keepPieceInfo", "keepTags", "keepViewerPreferences"],
  ...["landscape", "locked", "matchCase", "mergeFields", "modify", "multiline"],
  ...[
    "multiple",
    "objectStreams",
    "open",
    "plainMetadata",
    "print",
    "printHighQuality",
    "readOnly",
  ],
  ...[
    "repeatFoot",
    "required",
    "shiftPageLabels",
    "splitRows",
    "strikethrough",
    "subset",
    "tagged",
  ],
  ...["underline", "visible", "wholeWords"],
]);

/**
 * The name that an option has now, if it had this one in version 0.3. It would do nothing without a word, because
 * TypeScript does not look at options that come in a variable. Version 1.0 does not need this anymore.
 */
const newNameOf = (name: string): string | undefined =>
  name === "size" ? "fontSize" : name === "bookmarks" ? "keepBookmarks" : undefined;

const tellNewName = (name: string, newName: string, reporter: Reporter): void =>
  reportValue(reporter, `"${name}" is called "${newName}" now`, ". Kradat ignores the old name");

/**
 * What a caller gave, without what is no value. Only `undefined` says that something is not given: with `null` or
 * an empty text, somebody meant something, and it is not there.
 *
 * @param special An option of these for which something else counts: `null` is something as well, it is no text or not an
 *   empty one, although other options with its name are, or it is only a text. Or the function has an option with a name that others
 *   had in version 0.3
 */
export function optionsOf<T extends object>(
  given: T | undefined,
  reporter: Reporter,
  special: {
    [name in keyof T]?: "nullable" | "no text" | "not empty" | "only text" | "not renamed";
  } = {},
): T {
  if (given === undefined) {
    return {} as T;
  }

  if (given === null || typeof given !== "object") {
    reportValue(
      reporter,
      `The options have to be an object, and cannot be ${whatIs(given)}`,
      ". Kradat ignores them",
    );

    return {} as T;
  }

  let options = given;

  for (const name in given) {
    const value: unknown = given[name];
    const newName = newNameOf(name);

    if (newName !== undefined && value !== undefined && special[name] !== "not renamed") {
      tellNewName(name, newName, reporter);
    }

    // This runs for each call, so what is right costs as little as it can
    if (value === undefined) {
      continue;
    }

    if (value !== null && typeof value !== "string") {
      if ((special[name] ?? (ONLY_TEXTS.has(name) && "only text")) === "only text") {
        options = {
          ...options,
          [name]: writeAsText(value, name, reporter, ". Kradat ignores it"),
        };
      } else if (
        typeof value === "number" &&
        (OBJECTS.has(name) || (Number.isNaN(value) && !NUMBERS.has(name) && name !== "fontSize"))
      ) {
        // Comparisons take NaN for nothing, and it would be in the file, which nobody can save then
        reportValue(reporter, `"${name}" cannot be ${value}`, ". Kradat ignores it");
        options = { ...options, [name]: undefined };
      }

      continue;
    }

    const kind = special[name] ?? (NO_TEXTS.has(name) ? "no text" : undefined);

    if (
      value === null
        ? kind === "nullable"
        : kind !== "no text" && (value !== "" || (kind !== "not empty" && TEXTS.has(name)))
    ) {
      continue;
    }

    reportValue(
      reporter,
      `"${name}" cannot be ${value ? `the text "${value}"` : `${value === null ? "null" : "an empty text"}. To leave it out, use undefined`}`,
      ". Kradat ignores it",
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
    ". Kradat uses an empty list",
  );

  return [];
}

/** A text that a function needs. If it is none, it is what can be written of it, or empty. */
export function textFrom(given: string, name: string, reporter: Reporter): string {
  return typeof given === "string"
    ? given
    : (writeAsText(given, name, reporter, ". Kradat uses an empty text") ?? "");
}

/** @param nothing What happens if nothing can be written, to tell it */
function writeAsText(
  given: unknown,
  name: string,
  reporter: Reporter,
  nothing: string,
): string | undefined {
  const written = writtenAs(given);

  reportValue(
    reporter,
    `The ${name} has to be a text, and cannot be ${whatIs(given)}`,
    written === undefined
      ? nothing
      : // Nobody should find a password in the logs of a server
        name === "password"
        ? ". Kradat uses it as a text"
        : `. Kradat uses "${written}" instead`,
  );

  return written;
}

/** The same for a text that people find something by, such as the name of a layer. Without one, it is a mistake. */
export function nameFrom(given: string, name: string, reporter: Reporter): string {
  if (given === "") {
    reportValue(reporter, `The ${name} cannot be empty`, ". Kradat leaves it empty");
  }

  return textFrom(given, name, reporter);
}

/**
 * What to write for a value that is no text, such as a number or a date. Undefined if people could not read it: nobody
 * should get a bill with "NaN" or "[object Object]" on it.
 */
export function writtenAs(value: unknown): string | undefined {
  const written = isWritable(value) ? value.toString() : undefined;

  return written?.startsWith("[object ") ? undefined : written;
}

const isWritable = (value: unknown): value is { toString(): string } =>
  value !== undefined &&
  value !== null &&
  typeof value !== "function" &&
  (typeof value !== "object" || "toString" in value) &&
  (typeof value !== "number" || Number.isFinite(value));

/**
 * What a value can be, or `any` for everything that is something. A `name` is a text that is not empty, and `no text` is
 * for true and false: `"false"` is true
 */
type ValueKind = "name" | "text" | "no text" | "any";

/** The same for one that somebody changes. With `or nothing`, `null` takes it away */
export type ChangeKind = keyof typeof KINDS;

const KINDS = {
  name: { kind: "name", canBeNothing: false },
  text: { kind: "text", canBeNothing: false },
  "no text": { kind: "no text", canBeNothing: false },
  any: { kind: "any", canBeNothing: false },
  "text or nothing": { kind: "text", canBeNothing: true },
  "no text or nothing": { kind: "no text", canBeNothing: true },
  "any or nothing": { kind: "any", canBeNothing: true },
} as const satisfies Record<string, { kind: ValueKind; canBeNothing: boolean }>;

/**
 * What to change of something, for functions such as `updatePage()`. What is `undefined` stays as it is, and so does what
 * cannot be, which is told. Look at all of it with this before you change the first one: during development, nothing
 * changes then if one of them is wrong.
 *
 * @param kinds What can be changed. What else is given counts for nothing, as in options
 * @param of What it belongs to, such as "a page"
 */
export function changesOf<T extends object>(
  given: T,
  kinds: { readonly [name in keyof T]-?: ChangeKind },
  of: string,
  reporter: Reporter,
): Partial<T> {
  needNames(given, `changes of ${of}`);

  const changes: Partial<T> = {};

  for (const name in given) {
    const newName = newNameOf(name);

    if (newName !== undefined && newName in kinds && given[name] !== undefined) {
      tellNewName(name, newName, reporter);
    }
  }

  for (const name in kinds) {
    const value: unknown = given[name];
    const { kind, canBeNothing } = KINDS[kinds[name]];
    const isNothing = value === null && canBeNothing;

    if (value !== undefined && (isNothing || canSet(value, kind, `${name} of ${of}`, reporter))) {
      changes[name] = given[name];
    }
  }

  return changes;
}

/** What only some kinds of a thing have, such as the `align` of a field. Nobody can give it for the others */
export type OnlyFor<Kinds, T, Value> = [T] extends [Kinds] ? Value : never;

/** What to make of a value that somebody has named. `null` stays, because it takes something away. */
export function madeOf<T, R>(
  value: T | null | undefined,
  make: (value: T) => R,
): R | null | undefined {
  if (value === undefined) {
    return undefined;
  }

  return value === null ? null : make(value);
}

/** Whether something can have this value. If not, that is told, and it has to stay as it was. */
export function canSet(given: unknown, kind: ValueKind, name: string, reporter: Reporter): boolean {
  const isRight =
    kind === "text"
      ? typeof given === "string"
      : given !== null &&
        given !== "" &&
        (kind === "any" || (typeof given === "string") === (kind === "name"));

  if (!isRight) {
    reportValue(reporter, `The ${name} cannot be ${whatIs(given)}`, ". Kradat keeps the old value");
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

/**
 * Make sure that there is an object with values by their names. A `Map` or `FormData` looks like one, but has no
 * properties, so nothing would happen.
 */
export function needNames(given: object, name: string): void {
  needKind(given, "object", name);

  if (Symbol.iterator in given) {
    throw new PdfError(
      "invalid-use",
      `The ${name} have to be an object with names and values. For a Map, FormData or URLSearchParams, use Object.fromEntries()`,
    );
  }
}

/** The same where nobody may go on without a value: something would be less safe than it seems, or gone for good. */
export function strictOptionsOf<T extends object>(given: T | undefined): T {
  const options = optionsOf(given, STRICT);
  const { date }: { date?: Partial<Date> } = options;

  // Each comparison with an invalid date is false, so certificates that have expired looked fine
  if (date !== undefined && !Number.isFinite(date.getTime?.())) {
    throw new PdfError(
      "invalid-use",
      `The date has to be a valid Date, and cannot be ${date.getTime ? "an invalid one" : whatIs(date)}`,
    );
  }

  return options;
}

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
    // They can be what is wrong
    const { onError, onWarning }: Listeners = Object(listeners);

    if (typeof onError === "function") {
      onError(error);
    } else if (isDevelopment()) {
      throw error;
    } else if (typeof onWarning === "function") {
      onWarning(error);
    } else {
      console.warn(`kradat: ${error.message}${outcome}`);
    }
  },
});
