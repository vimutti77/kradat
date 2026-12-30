/**
 * Reads the scripts of form fields. None of them runs here, but most only call a function of
 * Acrobat, with values that say everything.
 */

/** A script as its words, texts and signs. A text without an end goes on to that of the script */
export const tokensOf = (script: string): string[] =>
  script.match(/"(?:[^"\\]|\\[^]?)*(?:"|$)|'(?:[^'\\]|\\[^]?)*(?:'|$)|[\w$]+|\S/g) ?? [];

/** What letters stand for after a backslash. All others stand for themselves */
const ESCAPES: Record<string, string> = {
  ...{ b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" },
  "0": "\0",
  // The text goes on in the next line
  "\n": "",
};

/** What a text says that is written as in JavaScript. */
export const unquote = (literal: string): string =>
  literal
    .slice(1, -1)
    .replace(/\\(?:u([\da-f]{4})|x([\da-f]{2})|([^]))/gi, (_, long, short, char) =>
      char === undefined
        ? String.fromCharCode(Number.parseInt(long ?? short, 16))
        : (ESCAPES[char] ?? char),
    );

const isText = (token: string | undefined): token is string => /^["']/.test(token ?? "");

/** What a field is calculated from. */
export interface Calculation {
  /** How, such as `SUM`, as the script has it */
  kind: string;
  /** The names of the fields */
  fields: string[];
}

/**
 * Read a script such as `AFSimple_Calculate("SUM", new Array("a", "b"))`. Undefined if it does
 * something else.
 */
export function readCalculation(script: string): Calculation | undefined {
  const tokens = tokensOf(script);

  while (tokens.at(-1) === ";") {
    tokens.pop();
  }

  const [call, open, kind, comma, ...rest] = tokens;

  if (
    call !== "AFSimple_Calculate" ||
    open !== "(" ||
    !isText(kind) ||
    comma !== "," ||
    rest.pop() !== ")"
  ) {
    return undefined;
  }

  const fields = readNames(rest);

  return fields && { kind: unquote(kind), fields };
}

/** The names in `new Array("a", "b")`, `["a", "b"]` or `"a, b"`. */
function readNames(tokens: readonly string[]): string[] | undefined {
  const [first = ""] = tokens;

  if (tokens.length === 1 && isText(first)) {
    return unquote(first)
      .split(",")
      .map(name => name.trim());
  }

  const start = first === "[" ? 1 : tokens.slice(0, 3).join(" ") === "new Array (" ? 3 : 0;
  const items = tokens.slice(start, -1);

  if (
    start === 0 ||
    tokens.length <= start ||
    tokens.at(-1) !== (start === 1 ? "]" : ")") ||
    // A name, a comma, a name, and so on
    items.some((token, i) => (i % 2 === 0 ? !isText(token) : token !== ","))
  ) {
    return undefined;
  }

  return items.filter(isText).map(unquote);
}

export const writeCalculation = ({ kind, fields }: Calculation): string =>
  `AFSimple_Calculate(${JSON.stringify(kind)}, new Array(${fields.map(name => JSON.stringify(name)).join(", ")}));`;
