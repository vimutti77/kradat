/** What new fields are made of. */

import { PRINT } from "../annotations/appearance";
import { scaleOf } from "../annotations/shapes";
import type { PdfPage } from "../document/page";
import { type Color, componentsOf } from "../graphics/color";
import { type Box, boxToArray } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { strokeOf } from "../graphics/values";
import { PdfError, whatIs } from "../syntax/errors";
import { needKind } from "../syntax/options";
import { type DictEntries, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import type { ButtonAction } from "./button-action";
import type { FieldOption } from "./choice-fields";
import { type FieldStyle, Flag } from "./field";
import type { Form } from "./form";
import { codeOfMark, type MarkStyle } from "./marks";

/** The options that all new fields have */
export interface FieldOptions extends FieldStyle {
  /**
   * The name that viewers show and screen readers read. Without it, viewers use the name of the
   * field
   */
  label?: string;
  /**
   * Whether viewers prevent people from changing the value. Your code can still change it. Defaults
   * to false
   */
  readOnly?: boolean;
  /** Whether people can only send the form if this field has a value. Defaults to false */
  required?: boolean;
  /** The color of the area. Without it, the area is transparent */
  fill?: Color;
  /** The color of the border. Without it, there is no border */
  stroke?: Color;
  /** The width of the border, in points. Defaults to 1 */
  strokeWidth?: number;
}

/** What all new fields but radio groups can have, whose buttons each have a tag. */
interface TaggedFieldOptions extends FieldOptions {
  /**
   * The tag that the field belongs to, for screen readers. Only documents with tags have this
   * option. Without it, screen readers read the field after everything that is already in
   * `pdf.tags`
   */
  tag?: PdfTag;
}

/** A new field, and its page */
export interface FieldOnPage {
  /** The name of the field in the values of the form. A dot makes a group, as in `address.city` */
  name: string;
  /** The page of the field */
  page: PdfPage;
}

/** A new field, and where to put it */
export interface PlacedField extends FieldOnPage, Box {}

/** A new field with options to choose from, and where to put it */
export interface PlacedChoiceField extends PlacedField {
  /** The options: strings, or objects if people should see another text than the value */
  options: ReadonlyArray<string | FieldOption>;
}

/** One of the buttons of a radio group */
export interface RadioButton extends Box {
  /** The value of the field if this button is on */
  value: string;
  /** The page of the button */
  page: PdfPage;
  /**
   * The tag that the button belongs to, for screen readers. Only documents with tags have this
   * option. Without it, screen readers read the button after everything that is already in
   * `pdf.tags`
   */
  tag?: PdfTag;
}

/** Buttons of which only one can be on, with the name of their field. */
export interface NamedRadioGroup {
  /** The name of the field in the values of the form, such as `address.city` */
  name: string;
  /** The buttons, each with its place, and the value of the field if the button is on */
  options: readonly RadioButton[];
}

export interface AddTextFieldOptions extends TaggedFieldOptions {
  /** The text in the field. Without it, the field is empty */
  value?: string;
  /** Whether the field can have several lines. Defaults to false */
  multiline?: boolean;
  /** Whether to show stars instead of the text, as for passwords. Defaults to false */
  password?: boolean;
  /** The maximum number of characters. Without it, there is no limit */
  maxLength?: number;
  /** Whether to show a cell for each character. This needs a `maxLength`. Defaults to false */
  comb?: boolean;
}

export interface AddCheckboxOptions extends Omit<TaggedFieldOptions, "font" | "align"> {
  /** Whether the box is checked. Defaults to false */
  value?: boolean;
  /** The mark in a checked box. Defaults to `check` */
  mark?: MarkStyle;
}

export interface AddRadioGroupOptions extends Omit<FieldOptions, "font" | "align"> {
  /** The value of the button that is on. Without it, all buttons are off */
  value?: string;
  /** The mark in the button that is on. Defaults to `circle` */
  mark?: MarkStyle;
}

export interface AddDropdownOptions extends TaggedFieldOptions {
  /** The value of the chosen option. Without it, nothing is chosen */
  value?: string;
  /** Whether people can also type a text that is not an option. Defaults to false */
  editable?: boolean;
}

export interface AddListBoxOptions extends TaggedFieldOptions {
  /** The values of the chosen options. Without it, nothing is chosen */
  value?: string | readonly string[];
  /** Whether people can choose several options. Defaults to false */
  multiple?: boolean;
}

export interface AddButtonOptions extends Omit<TaggedFieldOptions, "align" | "required"> {
  /**
   * The text on the button. Screen readers read it if there is no `label`. Without it, the button
   * is empty
   */
  text?: string;
  /** What happens when people click the button. Without it, nothing happens */
  action?: ButtonAction;
  /** Whether the button also appears on paper, where nobody can click it. Defaults to true */
  print?: boolean;
}

export interface AddSignatureFieldOptions {
  /** The distance from the left edge of the page, in points. Defaults to 0 */
  x?: number;
  /** The distance from the top edge of the page, in points. Defaults to 0 */
  y?: number;
  /** The width in points. Defaults to 0. Without a size, the field is not visible on the page */
  width?: number;
  /** The height in points. Defaults to 0 */
  height?: number;
  /**
   * The name that viewers show and screen readers read. Without it, viewers use the name of the
   * field
   */
  label?: string;
  /**
   * The tag that the field belongs to, for screen readers. Only documents with tags have this
   * option. Without it, screen readers read the field after everything that is already in
   * `pdf.tags`
   */
  tag?: PdfTag;
}

/** Where a new field is, or one of its buttons */
export type FieldPosition = Omit<RadioButton, "value">;

/** What makes the kinds of new fields different */
export interface NewField {
  /** Where its places are */
  positions: readonly FieldPosition[];
  /** Whether the places are buttons that belong together */
  isGroup?: boolean;
  /** Whether there is no text in it */
  isEmpty?: boolean;
  mark?: MarkStyle;
  flags?: Partial<Record<keyof typeof Flag, boolean>>;
  entries: DictEntries;
}

export function addTo(dict: PdfDict, key: string, value: PdfValue | undefined): void {
  dict.set(key, [...(dict.array(key) ?? []), value ?? null]);
}

const isFlag = (name: string): name is keyof typeof Flag => Object.hasOwn(Flag, name);

export const flagsOf = (flags: Partial<Record<keyof typeof Flag, boolean>>): number | undefined =>
  Object.keys(flags)
    .filter(isFlag)
    .reduce((all, name) => (flags[name] ? all | Flag[name] : all), 0) || undefined;

export function writeOptions(options: ReadonlyArray<string | FieldOption>): PdfValue[] {
  needKind(options, "list", "options of a field");

  return options.map(option => {
    if (typeof option === "string") {
      return PdfString.ofText(option);
    }

    if (typeof option !== "object" || option === null) {
      throw new PdfError(
        "invalid-use",
        `An option of a field has to be a text, or an object with a value and a label, and cannot be ${whatIs(option)}`,
      );
    }

    needKind(option.value, "text", "value of an option");
    needKind(option.label, "text", "label of an option");

    return [PdfString.ofText(option.value), PdfString.ofText(option.label)];
  });
}

export function newWidget(
  { page, x, y, width, height }: FieldPosition,
  { fill, stroke, ...options }: FieldOptions,
  mark: MarkStyle | undefined,
): PdfDict {
  const { context } = page;
  const { strokeWidth = 1 } = strokeOf({ strokeWidth: options.strokeWidth }, context);

  return new PdfDict({
    Type: PdfName.of("Annot"),
    Subtype: PdfName.of("Widget"),
    Rect: boxToArray(page.matrix.applyToBox({ x, y, width, height })),
    P: page.ref,
    F: PRINT,
    MK: new PdfDict({
      // So that it stands upright for people who see the page
      R: page.rotation || undefined,
      // As in drawings, `false` is none in apps without TypeScript, such as from `isOpen && "#f00"`
      BG: fill ? [...componentsOf(fill, context)] : undefined,
      BC: stroke ? [...componentsOf(stroke, context)] : undefined,
      CA: mark && PdfString.ofText(codeOfMark(mark)),
    }),
    BS: new PdfDict({ W: strokeWidth * scaleOf(page.matrix) }),
  });
}

/** Make sure that a field can be there. */
export function checkPosition(
  { objects: { context } }: Form,
  { page, x, y, width, height, tag }: FieldPosition,
  canBeEmpty = false,
): void {
  if (!context.list.pages.includes(page)) {
    throw page instanceof Object && page.context !== context
      ? new PdfError("foreign-object", "The page belongs to another document")
      : new PdfError("invalid-use", "The page was removed from the document");
  }

  const wrong = [x, y, width, height].find(value => !Number.isFinite(value));

  if (wrong !== undefined) {
    throw new PdfError("invalid-use", `A position or a size cannot be ${wrong}`);
  }

  if (!(width > 0 && height > 0) && !(canBeEmpty && width === 0 && height === 0)) {
    throw new PdfError("invalid-use", `A field cannot be ${width} × ${height}`);
  }

  if (tag) {
    context.tags?.checkAnnotation(tag);
  }
}
