/** Reads style sheets, as far as SVG files use them (https://www.w3.org/TR/CSS21/, https://www.w3.org/TR/selectors-4/). */

import { PdfError } from "../syntax/errors";
import { elementsIn, type XmlElement } from "./xml";

export interface Declaration {
  name: string;
  value: string;
  isImportant: boolean;
}

type Test = (element: XmlElement) => boolean;

/** Tests from right to left, each with what is between it and the one before */
interface Selector {
  parts: Array<{ test: Test; combinator: string }>;
  /** How exactly it says what it is for. The rule with the higher number wins */
  weight: number;
  /** An ID, a class or a type that elements need for it, such as `.red`. Empty if they need none */
  key: string;
}

interface Rule {
  /** Which one it is, counted from the first */
  place: number;
  declarations: Declaration[];
}

/** How often to compare an element with a part of a selector. Large maps need a million of them */
const MAX_TESTS = 20_000_000;

/** What people do with a page, how they like it, or for a file inside of an HTML element. A document has nothing of that */
const FOR_USERS =
  /::|:(?:active|any-link|focus|focus-visible|focus-within|host|hover|link|target|visited)\b/i;

/** Of blocks in blocks. Each is read once more for every one around it */
const MAX_DEPTH = 10;

/** The rules of all `<style>` elements. */
export class StyleSheet {
  /**
   * By the keys of their selectors. Drawing programs write a class for each look, so that comparing
   * every element with every rule takes seconds
   */
  private readonly rules = new Map<string, Array<{ selector: Selector; rule: Rule }>>();
  private count = 0;
  private tests = 0;
  /** Selectors and conditions that Kradat does not know. Their rules are left out */
  readonly unknown = new Set<string>();

  /** @param media What it is for, such as `print` */
  add(text: string, media = ""): void {
    const isForPaper = isForPrint(media);

    if (isForPaper) {
      // The signs around comments of HTML are allowed here, and mean nothing
      this.read(withoutComments(text).replaceAll("<!--", " ").replaceAll("-->", " "));
    } else if (isForPaper === undefined) {
      this.unknown.add(`@media ${media}`);
    }
  }

  private read(text: string, depth = 0): void {
    let pos = 0;

    while (pos < text.length) {
      const start = findSign(text, pos, "{;");
      const head = text.slice(pos, start).trim();

      // Rules such as @import have no block
      if (text[start] !== "{") {
        pos = start + 1;
        continue;
      }

      const end = findSign(text, start + 1, "}");
      const block = text.slice(start + 1, end);

      pos = end + 1;

      if (!head.startsWith("@")) {
        this.addRule(head, { place: this.count++, declarations: parseDeclarations(block) });

        // Rules in rules, such as "& .red { … }"
        const inner = findSign(block, 0, "{");

        if (inner < block.length) {
          this.unknown.add(block.slice(block.lastIndexOf(";", inner) + 1, inner).trim());
        }
      } else if (/^@media\b/i.test(head)) {
        const isForPaper = isForPrint(head.slice("@media".length));

        if (isForPaper && depth < MAX_DEPTH) {
          this.read(block, depth + 1);
        } else if (isForPaper === undefined) {
          this.unknown.add(head);
        }
      } else if (/^@(?:container|layer|scope|supports)\b/i.test(head)) {
        this.unknown.add(head);
      }
    }
  }

  private addRule(head: string, rule: Rule): void {
    for (const text of splitAt(head, ",")) {
      const selector = parseSelector(text);

      if (selector) {
        const others = this.rules.get(selector.key);

        if (others) {
          others.push({ selector, rule });
        } else {
          this.rules.set(selector.key, [{ selector, rule }]);
        }
      } else if (!FOR_USERS.test(text)) {
        this.unknown.add(text);
      }
    }
  }

  /** What the rules say about an element. What counts more comes later. */
  declarationsFor(element: XmlElement): Declaration[] {
    // With the highest weight of the selectors that are for this element
    const found = new Map<Rule, number>();

    for (const key of keysOf(element)) {
      for (const { selector, rule } of this.rules.get(key) ?? []) {
        if (selector.weight > (found.get(rule) ?? -1) && this.matches(selector.parts, element)) {
          found.set(rule, selector.weight);
        }
      }
    }

    return [...found]
      .sort(([a, weight], [b, other]) => weight - other || a.place - b.place)
      .flatMap(([{ declarations }]) => declarations);
  }

  private matches(parts: Selector["parts"], element: XmlElement, index = 0): boolean {
    const { test, combinator } = parts[index];

    if (++this.tests > MAX_TESTS) {
      throw new PdfError("too-large", "The SVG file has too many rules for too many elements");
    }

    if (!test(element)) {
      return false;
    }

    if (index === parts.length - 1) {
      return true;
    }

    const goesOn = (next: XmlElement | undefined): boolean =>
      next !== undefined && this.matches(parts, next, index + 1);

    if (combinator === ">") {
      return goesOn(element.parent);
    }

    if (combinator === "+") {
      return goesOn(siblingsOf(element)[placeOf(element) - 1]);
    }

    if (combinator === "~") {
      const siblings = siblingsOf(element);

      for (let i = placeOf(element) - 1; i >= 0; i--) {
        if (goesOn(siblings[i])) {
          return true;
        }
      }

      return false;
    }

    for (let { parent } = element; parent; { parent } = parent) {
      if (goesOn(parent)) {
        return true;
      }
    }

    return false;
  }
}

/**
 * Whether the conditions of a style sheet are true for a document, which is printed. Paper is light. Undefined if Kradat
 * cannot say it, such as for the width of a window.
 */
export function isForPrint(conditions: string): boolean | undefined {
  const answers = splitAt(conditions, ",").map(answerTo);

  return answers.length === 0 || anyOf(answers);
}

/** True, false, or undefined if nobody can say it */
type Answer = boolean | undefined;

const anyOf = (answers: readonly Answer[]): Answer =>
  answers.includes(true) ? true : answers.includes(undefined) ? undefined : false;

const opposite = (answer: Answer): Answer => (answer === undefined ? undefined : !answer);

const allOf = (answers: readonly Answer[]): Answer => opposite(anyOf(answers.map(opposite)));

/** One condition, with others in brackets (https://www.w3.org/TR/mediaqueries-4/#mq-syntax) */
function answerTo(condition: string): Answer {
  const outer: Array<Array<string | { answer: Answer }>> = [];
  let parts: Array<string | { answer: Answer }> = [];

  for (const [word] of condition.toLowerCase().matchAll(/[()]|[^\s()]+/g)) {
    if (word === "(") {
      outer.push(parts);
      parts = [];
    } else if (word === ")") {
      const answer = parts.every(part => typeof part === "string")
        ? answerToFeature(parts.join(""))
        : answerOf(parts);

      parts = outer.pop() ?? [];
      parts.push({ answer });
    } else {
      parts.push(word);
    }
  }

  return outer.length > 0 ? undefined : answerOf(parts);
}

/** What the words between conditions make of their answers. Undefined if they are in the wrong places */
function answerOf(parts: ReadonlyArray<string | { answer: Answer }>): Answer {
  const [first, second] = parts;
  // In front of a type, such as "print", it is for all that follows. Otherwise, it is only for the next one
  const isForAll = (first === "not" || first === "only") && typeof second === "string";
  const answers: Answer[] = [];
  const words = new Set<string>();
  let hasType = false;
  let isNot = false;
  let isNext = true;

  for (const part of isForAll ? parts.slice(1) : parts) {
    if (isNext && part === "not" && !isNot) {
      isNot = true;
    } else if (isNext) {
      // Others are for something else than a document, such as "speech"
      const answer = typeof part === "string" ? part === "print" || part === "all" : part.answer;

      hasType ||= typeof part === "string";

      answers.push(isNot ? opposite(answer) : answer);
      isNot = false;
      isNext = false;
    } else if (part === "and" || part === "or") {
      words.add(part);
      isNext = true;
    } else {
      return undefined;
    }
  }

  if (isNext || words.size > 1 || (hasType && words.has("or"))) {
    return undefined;
  }

  const answer = words.has("or") ? anyOf(answers) : allOf(answers);

  return isForAll && first === "not" ? opposite(answer) : answer;
}

function answerToFeature(feature: string): Answer {
  const [name, value] = feature.split(":", 2);

  if (name === "prefers-color-scheme") {
    return value === undefined || value === "light";
  }

  // Nobody has said how they like a document, such as with fewer animations
  return name.startsWith("prefers-") ? value === "no-preference" : undefined;
}

/** The next one of these signs that is not in quotes, and not in a block that starts before it. */
function findSign(text: string, start: number, signs: string): number {
  let depth = 0;
  let quote = "";

  for (let i = start; i < text.length; i++) {
    const char = text[i];

    if (quote) {
      // They do not go on in the next line
      quote = char === quote || char === "\n" ? "" : quote;
    } else if (depth === 0 && signs.includes(char)) {
      return i;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "{") {
      depth++;
    } else if (char === "}" && depth > 0) {
      depth--;
    }
  }

  return text.length;
}

/** Divide a text, but not in quotes and brackets. */
export function splitAt(text: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (quote) {
      quote = char === quote ? "" : quote;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(" || char === "[") {
      depth++;
    } else if (char === ")" || char === "]") {
      depth--;
    } else if (char === separator && depth <= 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }

  return [...parts, text.slice(start)].map(part => part.trim()).filter(Boolean);
}

const withoutComments = (text: string): string => text.replace(/\/\*[^]*?(?:\*\/|$)/g, " ");

/** Read what is in the attribute `style`, or in the block of a rule. */
export function parseDeclarations(text: string): Declaration[] {
  return splitAt(withoutComments(text), ";").flatMap(part => {
    const [, name, rest = ""] = /^([-\w]+)\s*:([^]*)$/.exec(part) ?? [];
    // Not as a part of the expression above, which would try every space of a long text
    const mark = rest.lastIndexOf("!");
    const isImportant = mark >= 0 && /^!\s*important$/i.test(rest.slice(mark));
    const value = (isImportant ? rest.slice(0, mark) : rest).trim();

    return value
      ? { name: name.startsWith("--") ? name : name.toLowerCase(), value, isImportant }
      : [];
  });
}

const classesOf = (element: XmlElement): string[] =>
  (element.attributes.get("class") ?? "").split(/\s+/).filter(Boolean);

/** The keys of all selectors that can be for an element. */
const keysOf = (element: XmlElement): Set<string> =>
  new Set([
    "",
    element.name,
    ...classesOf(element).map(name => `.${name}`),
    `#${element.attributes.get("id") ?? ""}`,
  ]);

const children = new WeakMap<XmlElement, XmlElement[]>();
const places = new WeakMap<XmlElement, number>();

/** The elements with the same parent, and this one. */
function siblingsOf(element: XmlElement): readonly XmlElement[] {
  if (!element.parent) {
    return [element];
  }

  let siblings = children.get(element.parent);

  if (!siblings) {
    siblings = elementsIn(element.parent);
    children.set(element.parent, siblings);

    for (const [i, sibling] of siblings.entries()) {
      places.set(sibling, i);
    }
  }

  return siblings;
}

const placeOf = (element: XmlElement): number =>
  siblingsOf(element).length > 1 ? (places.get(element) ?? 0) : 0;

const NAME = "(?:[-\\w\\u0080-\\uffff]|\\\\.)+";
const PART = /* @__PURE__ */ (() =>
  new RegExp(
    `(\\*|${NAME})|#(${NAME})|\\.(${NAME})|\\[\\s*(${NAME})\\s*(?:([~|^$*]?=)\\s*(?:"([^"]*)"|'([^']*)'|([^\\]\\s]+))\\s*)?\\]|:(not|nth-child)\\(([^)]*)\\)|:([-\\w]+)`,
    "y",
  ))();

/** Read a selector. Undefined if it is about something that a document on paper does not have. */
function parseSelector(text: string): Selector | undefined {
  const parts: Selector["parts"] = [];
  let weight = 0;
  let tests: Test[] = [];
  let key = "";
  let pos = 0;
  const finish = (combinator: string): void => {
    const all = tests;

    parts.push({ test: element => all.every(test => test(element)), combinator });
    tests = [];
  };
  let before = "";

  while (pos < text.length) {
    const combinator = /\s*([>+~])\s*|\s+/y;

    combinator.lastIndex = pos;

    const gap = combinator.exec(text);

    if (gap && tests.length > 0) {
      finish(before);
      key = "";
      before = gap[1] ?? " ";
      pos = combinator.lastIndex;
      continue;
    }

    PART.lastIndex = pos;

    const match = PART.exec(text);

    if (!match) {
      return undefined;
    }

    // The next line can use it as well, for what is in :not()
    pos = PART.lastIndex;

    const part = parsePart(match);

    if (!part) {
      return undefined;
    }

    weight += part.weight;
    tests.push(part.test);

    // Fewer elements have the same ID than the same class, and fewer the same class than the type
    if (part.key && (!key || part.key.startsWith("#") || !/^[#.]/.test(key))) {
      ({ key } = part);
    }
  }

  if (tests.length === 0) {
    return undefined;
  }

  finish(before);

  return { parts: parts.reverse(), weight, key };
}

const [TYPE, CLASS, ID] = [1, 1000, 1_000_000];

function parsePart(
  match: RegExpExecArray,
): { test: Test; weight: number; key?: string } | undefined {
  const [, type, id, className, attribute, operator, double, single, plain, kind, inner, state] =
    match.map(text => text?.replaceAll("\\", ""));

  if (type !== undefined) {
    return type === "*"
      ? { test: () => true, weight: 0 }
      : { test: ({ name }) => name === type, weight: TYPE, key: type };
  }

  if (id !== undefined) {
    return { test: ({ attributes }) => attributes.get("id") === id, weight: ID, key: `#${id}` };
  }

  if (className !== undefined) {
    return {
      test: element => classesOf(element).includes(className),
      weight: CLASS,
      key: `.${className}`,
    };
  }

  if (attribute !== undefined) {
    const wanted = double ?? single ?? plain ?? "";

    return {
      test: ({ attributes }) => hasValue(attributes.get(attribute), operator, wanted),
      weight: CLASS,
    };
  }

  if (kind === "not") {
    const { parts = [], weight = 0 } = parseSelector(inner.trim()) ?? {};

    // Only the simple ones, as in the older standard
    return parts.length === 1 ? { test: element => !parts[0].test(element), weight } : undefined;
  }

  if (kind === "nth-child") {
    const isWanted = parseNth(inner);

    return (
      isWanted && {
        test: element => isWanted(placeOf(element) + 1),
        weight: CLASS,
      }
    );
  }

  const test = STATES[state];

  return test && { test, weight: CLASS };
}

const STATES: Record<string, Test | undefined> = {
  root: element => element.parent === undefined,
  "first-child": element => siblingsOf(element)[0] === element,
  "last-child": element => siblingsOf(element).at(-1) === element,
  "only-child": element => siblingsOf(element).length === 1,
};

function hasValue(
  value: string | undefined,
  operator: string | undefined,
  wanted: string,
): boolean {
  if (value === undefined) {
    return false;
  }

  switch (operator) {
    case undefined:
      return true;
    case "=":
      return value === wanted;
    case "~=":
      return value.split(/\s+/).includes(wanted);
    case "|=":
      return value === wanted || value.startsWith(`${wanted}-`);
    default:
      return (
        wanted !== "" &&
        (operator === "^="
          ? value.startsWith(wanted)
          : operator === "$="
            ? value.endsWith(wanted)
            : value.includes(wanted))
      );
  }
}

/** Such as `odd`, `3` or `2n + 1` */
function parseNth(text: string): ((index: number) => boolean) | undefined {
  const formula = text.replace(/\s/g, "").toLowerCase();
  const [step, first] =
    { odd: [2, 1], even: [2, 0] }[formula] ??
    /^(?:([-+]?\d*)n)?([-+]?\d+)?$/
      .exec(formula || "?")
      ?.slice(1)
      .map((part: string | undefined, i) =>
        part === undefined ? 0 : i === 0 && !/\d/.test(part) ? Number(`${part}1`) : Number(part),
      ) ??
    [];

  if (step === undefined) {
    return undefined;
  }

  return index =>
    step === 0 ? index === first : (index - first) % step === 0 && (index - first) / step >= 0;
}
