/**
 * CMaps: how the bytes of a string divide into codes, and what the codes stand for: glyphs of
 * a composite font (ISO 32000-1, 9.7.5), or text (9.10.3).
 */

/** Codes with the same number of bytes, each of them between two limits */
export interface CodeSpace {
  low: Uint8Array;
  high: Uint8Array;
}

interface Range<T> {
  first: number;
  last: number;
  value: T;
}

export const toNumber = (bytes: Uint8Array): number =>
  bytes.reduce((sum, byte) => sum * 256 + byte, 0);

/** Codes with what they stand for. Later entries win over earlier ones. */
class CodeTable<T> {
  private readonly single = new Map<number, T>();
  private readonly ranges: Array<Range<T>> = [];

  /** @param move What the n-th code of a range stands for, from what the first one does */
  constructor(private readonly move: (value: T, by: number) => T) {}

  get isEmpty(): boolean {
    return this.single.size === 0 && this.ranges.length === 0;
  }

  set(first: number, last: number, value: T): void {
    if (first === last) {
      this.single.set(first, value);
    } else if (last > first) {
      this.ranges.push({ first, last, value });
    }
  }

  get(code: number): T | undefined {
    const known = this.single.get(code);

    if (known !== undefined) {
      return known;
    }

    const range = this.ranges.findLast(({ first, last }) => code >= first && code <= last);

    if (!range) {
      return undefined;
    }

    const value = this.move(range.value, code - range.first);

    // Texts use the same codes again and again
    this.single.set(code, value);

    return value;
  }

  /** All codes, except that very long ranges are cut off. */
  *entries(): Generator<[code: number, value: T]> {
    for (const { first, last, value } of this.ranges) {
      for (let code = first; code <= Math.min(last, first + 0xffff); code++) {
        yield [code, this.get(code) ?? value];
      }
    }

    yield* this.single;
  }
}

export interface Code {
  value: number;
  /** How many bytes it has */
  size: number;
}

export class CMap {
  /** Whether the text runs from top to bottom */
  vertical = false;
  readonly spaces: CodeSpace[] = [];
  /** Numbers of glyphs (CIDs) */
  readonly cids = new CodeTable<number>((cid, by) => cid + by);
  readonly texts = new CodeTable<string>((text, by) => {
    const last = text.length - 1;

    // A pair of surrogates counts as one character
    return /[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text)
      ? text.slice(0, -2) +
          String.fromCodePoint(Math.min(text.codePointAt(last - 1)! + by, 0x10ffff))
      : text.slice(0, last) + String.fromCharCode(text.charCodeAt(last) + by);
  });
  /** What this one adds to */
  base?: CMap;
  /** Whether some of its ranges are longer than the format allows. Not every program reads them */
  hasLongRanges = false;

  cidOf(code: number): number | undefined {
    return this.cids.get(code) ?? this.base?.cidOf(code);
  }

  textOf(code: number, size = 2): string | undefined {
    return this.texts.get(code) ?? this.base?.textOf(code, size);
  }

  private get allSpaces(): CodeSpace[] {
    return this.base ? [...this.spaces, ...this.base.allSpaces] : this.spaces;
  }

  /** Divide a string into codes (9.7.6.3). */
  codesOf(bytes: Uint8Array): Code[] {
    const spaces = this.allSpaces;
    const codes: Code[] = [];

    for (let at = 0; at < bytes.length;) {
      const size = spaces.length ? sizeOfCode(spaces, bytes, at) : 2;
      const end = Math.min(at + size, bytes.length);
      let value = 0;

      while (at < end) {
        value = value * 256 + bytes[at++];
      }

      codes.push({ value, size });
    }

    return codes;
  }
}

function sizeOfCode(spaces: readonly CodeSpace[], bytes: Uint8Array, at: number): number {
  let best = 0;
  let bestSize = 4;

  for (const { low, high } of spaces) {
    let fits = 0;

    while (fits < low.length && bytes[at + fits] >= low[fits] && bytes[at + fits] <= high[fits]) {
      fits++;
    }

    if (fits === low.length) {
      return fits;
    }

    // An invalid code has the size of the space that it fits into longest
    if (fits > best || (fits === best && low.length < bestSize)) {
      best = fits;
      bestSize = low.length;
    }
  }

  return bestSize;
}
