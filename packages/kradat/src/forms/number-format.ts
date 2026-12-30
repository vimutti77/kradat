/**
 * Writes numbers in the way that a form asks for, such as `1,234.50`. Forms do so with a script that
 * calls a function of Acrobat. The script does not run here, but these calls are known.
 */

import { unquote } from "./scripts";

/** The signs for thousands and decimals, by the number that the scripts have for them */
const SIGNS: ReadonlyArray<readonly [thousands: string, decimals: string]> = [
  [",", "."],
  ["", "."],
  [".", ","],
  ["", ","],
  ["'", "."],
];

/** Longer texts are no numbers that people work with */
const LONGEST = 100;

export interface ShownNumber {
  text: string;
  /** Some forms show negative numbers in red, and without a sign */
  isRed: boolean;
}

/**
 * What a field shows for a number. Undefined if the script does something else, or the text is no
 * number.
 */
export function formatNumber(value: string, script: string): ShownNumber | undefined {
  const format = readFormat(script);
  const found = format && readNumber(value, format.thousands);

  if (!found) {
    return undefined;
  }

  const { isPercent, options, number, thousands, point } = format;

  const digits = write(found, isPercent ? 2 : 0, Math.min(20, Math.max(0, number(0))));
  const [whole, decimals] = digits;
  const amount = whole.replace(/\B(?=(?:\d{3})+$)/g, thousands) + (decimals && point + decimals);
  const unit = isPercent ? "%" : (options[4] ?? "");
  const isInFront = options[isPercent ? 2 : 5] === "true";
  const text = isInFront ? unit + amount : amount + unit;

  if (!found.isNegative || !/[1-9]/.test(amount)) {
    return { text, isRed: false };
  }

  // 0 is a minus sign, 1 is red, 2 is with brackets, and 3 is both
  const style = isPercent ? 0 : number(2);

  return {
    text: style === 0 ? `-${text}` : style === 1 ? text : `(${text})`,
    isRed: style === 1 || style === 3,
  };
}

/**
 * The number as the scripts of viewers read it: without signs for thousands, and with a point.
 * They take `1,234.50` for 1.234, and add that up. Undefined as for `formatNumber()`.
 */
export function plainNumber(value: string, script: string): string | undefined {
  const format = readFormat(script);
  const found = format && readNumber(value, format.thousands);

  return (
    found && (found.isNegative ? "-" : "") + found.whole + (found.decimals && `.${found.decimals}`)
  );
}

/** What a script asks for. Undefined if it does not show numbers. */
function readFormat(script: string) {
  const [, kind, list] =
    (script.length < 1000 && /^\s*AF(Number|Percent)_Format\s*\(([^]*)\)[\s;]*$/.exec(script)) ||
    [];

  if (!kind) {
    return undefined;
  }

  const options = readList(list);
  const number = (i: number) => Math.trunc(Number(options[i])) || 0;
  const [thousands, point] = SIGNS[number(1)] ?? SIGNS[0];

  return { isPercent: kind === "Percent", options, number, thousands, point };
}

/** The values between the brackets of a call. */
function readList(text: string): string[] {
  return (text.match(/"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|[^\s,"']+/g) ?? []).map(item =>
    /^["']/.test(item) ? unquote(item) : item,
  );
}

interface ReadNumber {
  isNegative: boolean;
  whole: string;
  decimals: string;
}

/** Read what people type, and what programs write: `1234.5`, `1,234.50`, `1.234,50` or `-1 234`. */
function readNumber(text: string, thousands: string): ReadNumber | undefined {
  const [, sign, digits] =
    (text.length <= LONGEST && /^([-+]?)([\d.,]+)$/.exec(text.replace(/[\s']/g, ""))) || [];

  if (!digits || !/\d/.test(digits)) {
    return undefined;
  }

  const at = Math.max(digits.lastIndexOf("."), digits.lastIndexOf(","));
  const isThousands =
    // There can be several of them, but only one in front of the decimals
    digits.indexOf(digits[at]) !== at ||
    // "1.234" stays a number as programs write it, also if the form has points for thousands
    (digits[at] === "," && thousands === "," && digits.length - at === 4);
  const end = at < 0 || isThousands ? digits.length : at;

  return {
    isNegative: sign === "-",
    whole: digits.slice(0, end).replace(/[.,]/g, ""),
    decimals: digits.slice(end + 1),
  };
}

/** Round a number. Not as a number of JavaScript, which has only 15 digits that are certain. */
function write(
  { whole, decimals }: ReadNumber,
  shift: number,
  wanted: number,
): [whole: string, decimals: string] {
  const left = wanted + shift;
  const digits = whole + decimals.slice(0, left).padEnd(left, "0");
  const rounded = BigInt(digits || 0) + (Number(decimals[left] ?? 0) >= 5 ? 1n : 0n);
  const text = String(rounded).padStart(wanted + 1, "0");

  return [text.slice(0, text.length - wanted), text.slice(text.length - wanted)];
}
