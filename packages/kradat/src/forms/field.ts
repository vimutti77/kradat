import type { PdfPage } from "../document/page";
import type { Font } from "../fonts/font";
import type { Color } from "../graphics/color";
import { type Box, boxFromArray } from "../graphics/matrix";
import { placedIn, viewOf } from "../graphics/places";
import type { FontChoice } from "../graphics/text-layout";
import { textSizeOf } from "../graphics/values";
import { type Reporter, reportValue, wordOf, type Words } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { decodeText } from "../syntax/text-string";
import {
  deref,
  type PdfDict,
  PdfName,
  PdfStream,
  PdfString,
  type PdfValue,
} from "../syntax/values";
import type { FieldAlign } from "./field-text";
import type { Form } from "./form";
import { type FieldNode, type FormObjects, valueIn } from "./form-objects";

/**
 * The value of a field. Its type depends on the type of the field, see the classes of the fields.
 */
export type FieldValue = string | boolean | readonly string[] | undefined;

/** A place of a field on a page. The same field can be in several places. */
export interface FieldPlace {
  /** The page of this place */
  readonly page: PdfPage;
  /** The position on the page */
  readonly box: Readonly<Box>;
  /** The raw object of the place, for everything that the functions do not cover */
  readonly dict: PdfDict;
}

/** So that callers get the same object each time, and can look for one in the list */
const known = new WeakMap<PdfDict, FieldPlace[]>();

/**
 * A place where a field is, with what the file says now: pages can be turned, and fields moved.
 *
 * @param isShared Whether it is on other pages as well
 */
export function placeOf(
  objects: FormObjects,
  dict: PdfDict,
  page: PdfPage,
  isShared = false,
): FieldPlace {
  const places = known.get(dict) ?? [];
  let place = isShared ? places.find(other => other.page === page) : places[0];

  if (!place) {
    place = {
      get page() {
        const pages = objects.pagesOf(dict);

        // The last one that it was on, if it was removed since
        return (page = pages.includes(page) ? page : (pages.at(-1) ?? page));
      },
      get box() {
        return placedIn(
          viewOf(this.page),
          boxOn(this.page, dict) ?? { x: 0, y: 0, width: 0, height: 0 },
        );
      },
      dict,
    };
    known.set(dict, [...places, place]);
  }

  return place;
}

/** Undefined if the file does not say where it is. */
function boxOn(page: PdfPage, dict: PdfDict): Box | undefined {
  const rect = boxFromArray(dict.numbers("Rect"));

  return rect && page.matrix.inverse?.applyToBox(rect);
}

/** The look of the text in a field */
export interface FieldStyle {
  /**
   * The font of the text. If you pass several fonts, Kradat writes each letter with the first font
   * that has it. Defaults to Helvetica for new fields
   */
  font?: FontChoice | readonly FontChoice[];
  /**
   * The font size in points, or `auto` for the largest size that fits. Defaults to `auto` for new
   * fields
   */
  fontSize?: number | "auto";
  /** The color of the text. Defaults to black for new fields */
  color?: Color;
  /** The alignment of the text. Defaults to `left` for new fields */
  align?: FieldAlign;
}

/** Bits of `/Ff` (12.7.3.1, 12.7.4) */
export const Flag = {
  readOnly: 1 << 0,
  required: 1 << 1,
  multiline: 1 << 12,
  password: 1 << 13,
  staysOn: 1 << 14,
  radio: 1 << 15,
  pushButton: 1 << 16,
  dropdown: 1 << 17,
  editable: 1 << 18,
  multiple: 1 << 21,
  comb: 1 << 24,
  /** Radio buttons with the same state go on and off together */
  inUnison: 1 << 25,
} as const;

/** The side that text is at, as files have it (12.7.3.3) */
export const QUADDING = { left: 0, center: 1, right: 2 } satisfies Words<FieldAlign>;

/** Undefined if nobody says a side, or one that there is not. */
export const alignOf = (
  align: FieldAlign | undefined,
  reporter: Reporter,
  outcome?: string,
): FieldAlign | undefined => wordOf(QUADDING, align, "align of a field", reporter, outcome);

export function quaddingOf(align: FieldAlign | undefined, reporter: Reporter): number | undefined {
  const side = alignOf(align, reporter);

  return side && QUADDING[side];
}

/** The text of a value, or the texts of several, to compare it with others. */
const plainOf = (value: PdfValue | undefined): unknown =>
  Array.isArray(value) ? value.map(textOf) : textOf(value);

/** A text in any of the ways that files have it. */
export function textOf(value: PdfValue | undefined): string | undefined {
  const target = deref(value);

  if (target instanceof PdfString || target instanceof PdfName) {
    return target.text;
  }

  if (target instanceof PdfStream) {
    return decodeText(decodeStream(target).data);
  }

  return typeof target === "number" ? String(target) : undefined;
}

/** A field of a form */
export abstract class PdfField {
  /** The type of the field */
  abstract readonly type: string;
  /** The value that people filled in or chose */
  abstract readonly value: FieldValue;
  /** @internal All fonts to write with. The file knows only the first one. Undefined for that one alone */
  fonts: readonly Font[] | undefined;

  /** @internal */
  constructor(
    /** @internal */
    readonly form: Form,
    /** @internal */
    readonly node: FieldNode,
  ) {}

  /** The full name, with a dot between its parts, such as `address.city` */
  get name(): string {
    return this.node.name;
  }

  /** The raw object of the field, for everything that the functions do not cover */
  get dict(): PdfDict {
    return this.node.chain[0];
  }

  /** The places of the field. Empty if it is not on any page. */
  get places(): readonly FieldPlace[] {
    const { objects } = this.form;

    return this.node.widgets.flatMap(dict => {
      const pages = objects.pagesOf(dict);

      return pages
        .filter(page => boxOn(page, dict))
        .map(page => placeOf(objects, dict, page, pages.length > 1));
    });
  }

  /** The name that viewers show and screen readers read */
  get label(): string | undefined {
    return textOf(this.entry("TU")) || undefined;
  }

  /** Whether viewers prevent people from changing the value. Your code can still change it. */
  get readOnly(): boolean {
    return this.has(Flag.readOnly);
  }

  /** Whether people can only send the form if this field has a value */
  get required(): boolean {
    return this.has(Flag.required);
  }

  /** @internal What it goes back to when somebody empties the form. Undefined for nothing */
  get resetValue(): unknown {
    const value = plainOf(this.entry("DV"));

    return value === "" || (Array.isArray(value) && value.length === 0) ? undefined : value;
  }

  /** @internal Whether it goes back to the value that it has. */
  get hasResetValue(): boolean {
    return JSON.stringify(plainOf(this.entry("V"))) === JSON.stringify(plainOf(this.entry("DV")));
  }

  /** @internal An entry of the field, which can be in a field above it. */
  entry(key: string) {
    return valueIn(this.node.chain, key);
  }

  /** @internal */
  has(flag: number): boolean {
    return (this.flags & flag) !== 0;
  }

  /** @internal */
  get flags(): number {
    const flags = this.entry("Ff");

    return typeof flags === "number" ? flags : 0;
  }
}

/** Tell that nobody will see a change, because the field was removed. */
export function checkThere(field: PdfField): void {
  // Not in the parameters: `form` and `node` are not in the published types, and TypeScript would look for them there
  const { form, node, name } = field;
  const { index, objects } = form;

  if (!index.nodes.has(node)) {
    reportValue(
      objects.context,
      `The field "${name}" was removed from the document`,
      ". Nobody will see the change",
    );
  }
}

/**
 * Set an entry of a field, or take it away. The one above it can have the same, which counts for all below (12.7.3.1), so
 * that the field has to say that it has nothing.
 *
 * @param nothing What says that
 */
export function setEntry(
  field: PdfField,
  key: string,
  value: PdfValue | undefined,
  nothing: PdfValue,
): void {
  field.dict.set(key, value);

  if (value === undefined && field.entry(key) !== undefined) {
    field.dict.set(key, nothing);
  }
}

export const setFlag = (field: PdfField, flag: number, value: boolean): void =>
  setEntry(field, "Ff", (value ? field.flags | flag : field.flags & ~flag) || undefined, 0);

/**
 * The size of the text in a field as files have it: 0 to choose one that fits (12.7.3.3).
 *
 * @param instead What it is if nobody has said something that can be
 */
export function fieldSizeOf(
  size: number | "auto" | undefined,
  reporter: Reporter,
  instead = 0,
): number {
  if (size === undefined) {
    return instead;
  }

  return size === "auto" || size === 0 ? 0 : textSizeOf(size, reporter, instead);
}
