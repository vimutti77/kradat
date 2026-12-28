/**
 * Text that goes from right to left. On the page, everything is in the order that it is seen,
 * and has to be turned around where it is read the other way. That is the reverse of what
 * Unicode Standard Annex #9 describes.
 */

import { clustersOf } from "./letters";
import { type GlyphLine, LARGE_GAP, type LineGlyph } from "./text-lines";

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const LEFT_TO_RIGHT = /\p{L}/u;
/** Numbers go from left to right in all writing systems, with the signs between their digits */
const NUMBER = /\p{Nd}/u;
const UNIT = /[%‰#°$€£¥฿₪]/;

type Direction = "left" | "right" | "number" | "none";

function directionOf(text: string): Direction {
  return NUMBER.test(text)
    ? "number"
    : RIGHT_TO_LEFT.test(text)
      ? "right"
      : LEFT_TO_RIGHT.test(text)
        ? "left"
        : "none";
}

/** Whether most of the letters are of a writing system that goes from right to left. */
export function isRightToLeft(glyphs: ReadonlyArray<{ text: string }>): boolean {
  let balance = 0;

  for (const { text } of glyphs) {
    const direction = directionOf(text);

    balance += direction === "right" ? 1 : direction === "left" ? -1 : 0;
  }

  return balance > 0;
}

/** Put the glyphs of a line in the order that they are read. */
export function toReadingOrder(line: GlyphLine, isPageTurned: boolean): GlyphLine {
  if (!line.glyphs.some(({ text }) => RIGHT_TO_LEFT.test(text))) {
    return line;
  }

  // Columns and cells are texts of their own
  const cells: LineGlyph[][] = [[]];

  for (const glyph of line.glyphs) {
    if (!glyph.glyph && glyph.end - glyph.start > line.size * LARGE_GAP) {
      cells.push([glyph], []);
    } else {
      cells.at(-1)!.push(glyph);
    }
  }

  const ordered = cells.map(cell => cellInOrder(cell, isPageTurned));

  return { ...line, glyphs: (isPageTurned ? ordered.reverse() : ordered).flat() };
}

function cellInOrder(glyphs: readonly LineGlyph[], isPageTurned: boolean): LineGlyph[] {
  const items = clustersOf(glyphs).map(cluster => ({
    cluster,
    direction: directionOf(cluster.map(({ text }) => text).join("")),
  }));
  const has = (direction: Direction) => items.some(item => item.direction === direction);

  if (!has("right")) {
    return [...glyphs];
  }

  const base = isPageTurned || !has("left") ? "right" : "left";
  const runs: Array<{ isTurned: boolean; items: LineGlyph[][] }> = [];

  for (const [i, direction] of resolve(
    items.map(item => item.direction),
    items.map(({ cluster }) => UNIT.test(cluster[0].text)),
    base,
  ).entries()) {
    const isTurned = direction === "right";
    const last = runs.at(-1);

    if (last?.isTurned === isTurned) {
      last.items.push(items[i].cluster);
    } else {
      runs.push({ isTurned, items: [items[i].cluster] });
    }
  }

  const turned = runs.flatMap(run => (run.isTurned ? [run.items.reverse().flat()] : []));

  mirrorBrackets(turned.flat());

  return (base === "right" ? runs.reverse() : runs).flatMap(run => run.items.flat());
}

/** Find out the direction of what has none of its own, by what is around it. */
function resolve(
  directions: readonly Direction[],
  isUnit: readonly boolean[],
  base: "left" | "right",
): Direction[] {
  const isStrong = (direction: Direction) => direction === "left" || direction === "right";

  return directions.map((direction, i) => {
    if (isStrong(direction)) {
      return direction;
    }

    const before = directions.slice(0, i).findLast(isStrong) ?? base;
    const after = directions.slice(i + 1).find(isStrong) ?? base;
    const [previous, next] = [directions[i - 1], directions[i + 1]];

    if (direction === "number") {
      return before === "left" && after === "left" ? "left" : "number";
    }

    if (
      (previous === "number" && next === "number") ||
      (isUnit[i] && (previous === "number" || next === "number"))
    ) {
      return "number";
    }

    return before === after ? before : base;
  });
}

const PAIRS = ["()", "[]", "{}", "«»", "‹›", "<>"];
const MIRRORED = new Map(PAIRS.flatMap(([a, b]) => [[a, b] as const, [b, a] as const]));
const OPENING = new Set(PAIRS.map(([a]) => a));

/**
 * Brackets look mirrored where text goes from right to left. Some files name the character,
 * and others what it looks like, which is seen by what opens and what closes.
 */
function mirrorBrackets(glyphs: LineGlyph[]): void {
  const brackets = glyphs.filter(({ text }) => MIRRORED.has(text));
  const pairs = (texts: readonly string[]) => {
    const open: string[] = [];
    let count = 0;

    for (const text of texts) {
      if (OPENING.has(text)) {
        open.push(text);
      } else if (open.at(-1) === MIRRORED.get(text)) {
        open.pop();
        count++;
      }
    }

    return count;
  };
  const texts = brackets.map(({ text }) => text);
  const mirrored = texts.map(text => MIRRORED.get(text)!);

  if (pairs(mirrored) > pairs(texts)) {
    for (const [i, glyph] of brackets.entries()) {
      glyph.text = mirrored[i];
    }
  }
}
