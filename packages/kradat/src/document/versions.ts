/** Compares values of two versions of a document, with everything that they refer to. */

import { sameBytes } from "../syntax/bytes";
import {
  type PdfArray,
  PdfDict,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
} from "../syntax/values";

type Container = PdfArray | PdfDict | PdfStream;
export type Raw = PdfValue | undefined;

export class Versions {
  /** What has rules of its own. Everything else only sees if it is that, and not what is in it */
  private readonly partners = new Map<Container, Container>();
  private readonly taken = new Set<Container>();
  /** What is known to be the same. It can contain itself */
  private readonly equal = new Map<Container, Set<Container>>();

  /**
   * Say that something in one version is the same thing in the other one, even if it has changed.
   * Then it has to be compared separately. Gives false if one of them is something else already.
   */
  pair(before: PdfDict, after: PdfDict): boolean {
    if (this.isPaired(before, after)) {
      return this.partners.get(before) === after;
    }

    this.partners.set(before, after);
    this.taken.add(after);

    return true;
  }

  isPaired(before: PdfDict, after: PdfDict): boolean {
    return this.partners.has(before) || this.taken.has(after);
  }

  changedKeys(before: PdfDict, after: PdfDict): string[] {
    return [...new Set([...before.keys(), ...after.keys()])].filter(
      key => !this.same(before.raw(key), after.raw(key)),
    );
  }

  same(before: Raw, after: Raw): boolean {
    const open: [Container, Container][] = [];
    const isSame = (a: Raw, b: Raw): boolean => {
      const [old, now] = [valueOf(a), valueOf(b)];

      if (!isContainer(old) || !isContainer(now)) {
        return (
          old === now ||
          (old instanceof PdfString && now instanceof PdfString && sameBytes(old.bytes, now.bytes))
        );
      }

      if (this.partners.has(old) || this.taken.has(now)) {
        return this.partners.get(old) === now;
      }

      const known = this.equal.get(old) ?? new Set();

      if (!known.has(now)) {
        this.equal.set(old, known.add(now));
        open.push([old, now]);
      }

      return true;
    };

    if (!isSame(before, after)) {
      return false;
    }

    // Not with functions that call themselves: lists of bookmarks can be longer than that allows
    for (let i = 0; i < open.length; i++) {
      if (!hasSameParts(...open[i], isSame)) {
        // What was only believed to be the same until now
        for (const [old, now] of open) {
          this.equal.get(old)?.delete(now);
        }

        return false;
      }
    }

    return true;
  }
}

type IsSame = (before: Raw, after: Raw) => boolean;

function hasSameParts(before: Container, after: Container, isSame: IsSame): boolean {
  if (before instanceof PdfStream) {
    return (
      after instanceof PdfStream &&
      isSameData(before.rawData, after.rawData) &&
      hasSameEntries(before.dict, after.dict, isSame)
    );
  }

  if (before instanceof PdfDict) {
    return after instanceof PdfDict && hasSameEntries(before, after, isSame);
  }

  return (
    Array.isArray(after) &&
    before.length === after.length &&
    before.every((item, i) => isSame(item, after[i]))
  );
}

const hasSameEntries = (before: PdfDict, after: PdfDict, isSame: IsSame): boolean =>
  before.entries().every(([key, value]) => isSame(value, after.raw(key))) &&
  after.keys().every(key => before.has(key) || isSame(undefined, after.raw(key)));

/** Both versions are in the same memory, and most of it was not touched */
const isSameData = (a: Uint8Array, b: Uint8Array): boolean =>
  (a.buffer === b.buffer && a.byteOffset === b.byteOffset && a.length === b.length) ||
  sameBytes(a, b);

export const valueOf = (value: Raw): Exclude<PdfValue, PdfRef> =>
  value instanceof PdfRef ? value.value : (value ?? null);

const isContainer = (value: Raw): value is Container =>
  Array.isArray(value) || value instanceof PdfDict || value instanceof PdfStream;

export const dictsIn = (items: PdfArray | undefined): PdfDict[] =>
  (items ?? []).map(valueOf).filter(item => item instanceof PdfDict);

/**
 * Find out which dictionaries of a list are in both versions, by the numbers of their objects. One that is in a list twice
 * counts twice: listed again, an annotation covers those that were on top of it.
 */
export function match(before: PdfArray | undefined, after: PdfArray | undefined) {
  const [old, now] = [before, after].map(items => {
    const times = new Map<number, number>();

    return new Map(
      (items ?? []).flatMap((item, i): [string, PdfDict][] => {
        const dict = valueOf(item);

        if (!(dict instanceof PdfDict)) {
          return [];
        }

        if (!(item instanceof PdfRef)) {
          return [[`at ${i}`, dict]];
        }

        const time = (times.get(item.num) ?? 0) + 1;

        times.set(item.num, time);

        return [[`${item.num} ${time}`, dict]];
      }),
    );
  });
  const left = [...old.keys()].filter(key => now.has(key));

  return {
    pairs: [...old].flatMap(([key, dict]): [PdfDict, PdfDict][] => {
      const partner = now.get(key);

      return partner ? [[dict, partner]] : [];
    }),
    removed: [...old].filter(([key]) => !now.has(key)).map(([, dict]) => dict),
    added: [...now].filter(([key]) => !old.has(key)).map(([, dict]) => dict),
    isInOrder: [...now.keys()].filter(key => old.has(key)).every((key, i) => key === left[i]),
  };
}
