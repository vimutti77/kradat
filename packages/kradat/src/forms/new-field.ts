/** What new fields are made of. */

import { PRINT } from "../annotations/appearance";
import type { PdfPage } from "../document/page";
import { type Color, componentsOf } from "../graphics/color";
import { type Box, boxToArray } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { type DictEntries, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import type { ButtonAction } from "./button-action";
import type { FieldOption } from "./choice-fields";
import { type FieldStyle, Flag } from "./field";
import { codeOfMark, type MarkStyle } from "./marks";

/** What all new fields can have. */
export interface FieldOptions extends FieldStyle {
  /** The name that people see, and hear from a screen reader */
  label?: string;
  readOnly?: boolean;
  required?: boolean;
  /** The color of the area */
  fill?: Color;
  /** The color of the edge. Without it, there is none */
  stroke?: Color;
  /** Defaults to 1 */
  strokeWidth?: number;
}

/** Where to put a new field. */
export interface FieldPosition extends Box {
  page: PdfPage;
  /** The tag to put it in, for screen readers. Only documents with tags have that */
  tag?: PdfTag;
}

export interface TextFieldOptions extends FieldOptions, FieldPosition {
  value?: string;
  multiline?: boolean;
  /** Show stars instead of what somebody types */
  password?: boolean;
  maxLength?: number;
  /** Make a cell for each of the characters that `maxLength` allows */
  comb?: boolean;
}

export interface CheckboxOptions extends Omit<FieldOptions, "font" | "align">, FieldPosition {
  value?: boolean;
  /** The sign for a checked box. Defaults to `check` */
  mark?: MarkStyle;
}

export interface RadioGroupOptions extends Omit<FieldOptions, "font" | "align"> {
  /** The buttons */
  options: ReadonlyArray<FieldPosition & { value: string }>;
  value?: string;
  /** The sign for the button that is on. Defaults to `circle` */
  mark?: MarkStyle;
}

export interface DropdownOptions extends FieldOptions, FieldPosition {
  /** Texts, or texts that differ from the value that the field gets */
  options: ReadonlyArray<string | FieldOption>;
  value?: string;
  /** Whether people can type something else */
  editable?: boolean;
}

export interface ListFieldOptions extends FieldOptions, FieldPosition {
  options: ReadonlyArray<string | FieldOption>;
  value?: string | readonly string[];
  /** Whether several options can be chosen */
  multiple?: boolean;
}

export interface ButtonOptions extends Omit<FieldOptions, "align" | "required">, FieldPosition {
  /** What is written on it. Screen readers say it if there is no `label` */
  text?: string;
  /** What happens when somebody presses it */
  action?: ButtonAction;
  /** Whether it is on printed pages, where nobody can press it. Defaults to true */
  print?: boolean;
}

export interface SignatureFieldOptions extends Partial<Box> {
  /** Without a size, nobody can see the field on the page */
  page: PdfPage;
  /** The name that people see, and hear from a screen reader */
  label?: string;
  /** The tag to put it in, for screen readers. Only documents with tags have that */
  tag?: PdfTag;
}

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

export const writeOptions = (options: ReadonlyArray<string | FieldOption>): PdfValue[] =>
  options.map(option =>
    typeof option === "string"
      ? PdfString.ofText(option)
      : [PdfString.ofText(option.value), PdfString.ofText(option.label)],
  );

export function newWidget(
  { page, x, y, width, height }: FieldPosition,
  { fill, stroke, strokeWidth = 1 }: FieldOptions,
  mark: MarkStyle | undefined,
): PdfDict {
  return new PdfDict({
    Type: PdfName.of("Annot"),
    Subtype: PdfName.of("Widget"),
    Rect: boxToArray(page.matrix.applyToBox({ x, y, width, height })),
    P: page.ref,
    F: PRINT,
    MK: new PdfDict({
      // So that it stands upright for people who see the page
      R: page.rotation || undefined,
      BG: fill && [...componentsOf(fill)],
      BC: stroke && [...componentsOf(stroke)],
      CA: mark && PdfString.ofText(codeOfMark(mark)),
    }),
    BS: new PdfDict({ W: strokeWidth }),
  });
}
