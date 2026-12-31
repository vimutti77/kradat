/** Writes the operators that draw a page (ISO 32000-1, 7.8.2 and Annex A). */

import { ascii, ByteBuffer } from "../syntax/bytes";
import { PdfError, type Words } from "../syntax/errors";
import { serialize } from "../syntax/serialize";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfRef, type PdfValue } from "../syntax/values";
import type { Matrix } from "./matrix";

/** Something has no place, usually because of a calculation with something undefined. */
export class PlaceError extends PdfError {
  constructor(value: number) {
    super("invalid-use", `A position or a size cannot be ${value}`);
  }
}

/** Gives the first number that is not a position or size. */
export const findNoPlace = (values: readonly number[]): number | undefined =>
  values.find(value => !(Math.abs(value) < 1e15));

/** A number with as many digits as make a difference, and never with an exponent. */
export function formatCoordinate(value: number): string {
  if (!(Math.abs(value) < 1e15)) {
    throw new PlaceError(value);
  }

  return String(Number.isInteger(value) ? value : Math.round(value * 1e4) / 1e4 || 0);
}

/** Kinds of things that content refers to by name (7.8.3) */
export type ResourceKind = "ExtGState" | "Font" | "Pattern" | "Properties" | "Shading" | "XObject";

const PREFIXES: Record<ResourceKind, string> = {
  ExtGState: "GS",
  Font: "F",
  Pattern: "P",
  Properties: "L",
  Shading: "Sh",
  XObject: "X",
};

/** Gives names to what content uses, in the dictionary that the content belongs to. */
export class Resources {
  /** For each kind, the names of all objects that are in the dictionary */
  private readonly names = new Map<ResourceKind, Map<PdfRef, string>>();
  /** How many objects there have to be, if only this class has added some */
  private count: number;

  /**
   * @param dict Its own dictionary, that nothing else uses
   * @param taken Names that content uses already, even if the dictionary does not have them
   */
  constructor(
    readonly dict: PdfDict,
    private readonly taken: ReadonlySet<string> = new Set(),
  ) {
    this.count = countIn(dict);
  }

  /** Whether somebody else has changed the dictionary. */
  get isChanged(): boolean {
    return countIn(this.dict) !== this.count;
  }

  /** The name of an object. It is added if it is not there yet. */
  nameOf(kind: ResourceKind, ref: PdfRef): string {
    const names = this.namesOf(kind);
    let name = names.get(ref);

    if (name === undefined) {
      const entries = this.dict.dict(kind) ?? new PdfDict();

      this.dict.set(kind, entries);
      name = this.unusedName(entries, PREFIXES[kind]);
      entries.set(name, ref);
      names.set(ref, name);
      this.count++;
    }

    return name;
  }

  private namesOf(kind: ResourceKind): Map<PdfRef, string> {
    let names = this.names.get(kind);

    if (!names) {
      names = new Map();

      for (const [name, value] of this.dict.dict(kind)?.entries() ?? []) {
        if (value instanceof PdfRef && !names.has(value)) {
          names.set(value, name);
        }
      }

      this.names.set(kind, names);
    }

    return names;
  }

  private unusedName(entries: PdfDict, prefix: string): string {
    let number = entries.size + 1;

    while (entries.has(`${prefix}${number}`) || this.taken.has(`${prefix}${number}`)) {
      number++;
    }

    return `${prefix}${number}`;
  }
}

const countIn = (dict: PdfDict): number =>
  dict.keys().reduce((sum, key) => sum + (dict.dict(key)?.size ?? 0), 0);

/** Collects operators. */
export class ContentWriter {
  private readonly buffer = new ByteBuffer();

  get length(): number {
    return this.buffer.length;
  }

  get bytes(): Uint8Array {
    return this.buffer.finish();
  }

  /** Forget what came after this length. */
  cut(length: number): void {
    this.buffer.length = length;
  }

  /** Add an operator with its operands in front. */
  op(operator: string, ...operands: Array<number | string>): this {
    for (const operand of operands) {
      this.buffer.text(typeof operand === "number" ? formatCoordinate(operand) : operand);
      this.buffer.push(0x20);
    }

    this.buffer.text(operator);
    this.buffer.push(0x0a);

    return this;
  }

  /** Add a value, as an operand of the operator that comes next. */
  value(value: PdfValue): this {
    serialize(this.buffer, value, () => {
      throw new TypeError("Page content cannot contain references to objects");
    });
    this.buffer.push(0x20);

    return this;
  }

  raw(bytes: Uint8Array | string): this {
    this.buffer.append(typeof bytes === "string" ? ascii(bytes) : bytes);

    return this;
  }

  transform({ a, b, c, d, e, f }: Matrix): this {
    return this.op("cm", ...[a, b, c, d].map(value => plain(String(roundFactor(value)))), e, f);
  }

  /** Set a pattern as the color for areas or for lines (8.7.3.1). */
  pattern(name: string, use: "fill" | "stroke"): this {
    const [space, color] = use === "fill" ? ["cs", "scn"] : ["CS", "SCN"];

    return this.op(space, "/Pattern").op(color, `/${name}`);
  }

  /** Set the color for areas or for lines, by its components. */
  color(components: readonly number[], use: "fill" | "stroke"): this {
    const operator = { 1: "g", 3: "rg", 4: "k" }[components.length] ?? "g";

    return this.op(use === "fill" ? operator : operator.toUpperCase(), ...components);
  }
}

/** The factors of a matrix need more digits than positions, because they are multiplied by them */
function roundFactor(value: number): number {
  // As 0, it would be a drawing that nobody can see, and nobody hears of
  if (!Number.isFinite(value)) {
    throw new PlaceError(value);
  }

  return Math.round(value * 1e8) / 1e8 || 0;
}

/** A matrix for a dictionary, with as many digits as make a difference. */
export const roundMatrix = ({ a, b, c, d, e, f }: Matrix): number[] => [
  ...[a, b, c, d].map(roundFactor),
  ...[e, f].map(value => Number(formatCoordinate(value))),
];

/** Numbers below 0.000001 have an exponent, which PDF does not know */
const plain = (text: string): string => (text.includes("e") ? "0" : text);

/** Parameters that only a dictionary can set (8.4.5). */
export interface DrawingState {
  /** The opacity, from 0 for invisible to 1 for solid */
  opacity?: number;
  blend?: BlendMode;
  /** A group whose brightness says how much can be seen (11.6.5.3) */
  mask?: PdfRef;
}

/** How colors mix with the colors behind them (ISO 32000-1, tables 136 and 137) */
export type BlendMode =
  | "Normal"
  | "Multiply"
  | "Screen"
  | "Overlay"
  | "Darken"
  | "Lighten"
  | "ColorDodge"
  | "ColorBurn"
  | "HardLight"
  | "SoftLight"
  | "Difference"
  | "Exclusion"
  | "Hue"
  | "Saturation"
  | "Color"
  | "Luminosity";

export const BLEND_MODES: Words<BlendMode> = {
  Normal: true,
  Multiply: true,
  Screen: true,
  Overlay: true,
  Darken: true,
  Lighten: true,
  ColorDodge: true,
  ColorBurn: true,
  HardLight: true,
  SoftLight: true,
  Difference: true,
  Exclusion: true,
  Hue: true,
  Saturation: true,
  Color: true,
  Luminosity: true,
};

/** The dictionaries for drawing states. A document has only one for each. */
export class DrawingStates {
  private readonly refs = new Map<string, PdfRef>();

  constructor(private readonly objects: ObjectStore) {}

  get({ opacity = 1, blend = "Normal", mask }: DrawingState): PdfRef {
    const key = `${opacity} ${blend} ${mask?.num}`;
    let ref = this.refs.get(key);

    if (!ref) {
      const dict = new PdfDict({ CA: opacity, ca: opacity, BM: PdfName.of(blend) });

      if (mask) {
        dict.set("SMask", new PdfDict({ S: PdfName.of("Luminosity"), G: mask }));
      }

      ref = this.objects.add(dict);
      this.refs.set(key, ref);
    }

    return ref;
  }
}
