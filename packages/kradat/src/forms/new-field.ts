/** What new fields are made of. */

import { PRINT } from "../annotations/appearance";
import type { PdfPage } from "../document/page";
import { type Color, componentsOf } from "../graphics/color";
import { type Box, boxToArray } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { strokeOf } from "../graphics/values";
import { type DictEntries, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import type { ButtonAction } from "./button-action";
import type { FieldOption } from "./choice-fields";
import { type FieldStyle, Flag } from "./field";
import { codeOfMark, type MarkStyle } from "./marks";

/** What all new fields can have. */
export interface FieldOptions extends FieldStyle {
  /**
   * The name that people see, and hear from a screen reader. Without it, that is the name of the
   * field
   */
  label?: string;
  /** Whether viewers let nobody change it. You still can. Defaults to false */
  readOnly?: boolean;
  /** Whether the form can only be sent with a value. Defaults to false */
  required?: boolean;
  /** The color of the area. Without it, people see the page behind the field */
  fill?: Color;
  /** The color of the edge. Without it, there is none */
  stroke?: Color;
  /** How wide the edge is, in points. Defaults to 1 */
  strokeWidth?: number;
}

/** Where to put a new field. */
export interface FieldPosition extends Box {
  /** The page to put it on */
  page: PdfPage;
  /** The tag to put it in, for screen readers. Only documents with tags have that */
  tag?: PdfTag;
}

export interface AddTextFieldOptions extends FieldOptions, FieldPosition {
  /** The text to fill in. Without it, the field is empty */
  value?: string;
  /** Whether it can have several lines. Defaults to false */
  multiline?: boolean;
  /** Show stars instead of what somebody types. Defaults to false */
  password?: boolean;
  /** How many characters it can have. Without it, any number */
  maxLength?: number;
  /**
   * Make a cell for each of the characters that `maxLength` allows, which it needs then. Defaults
   * to false
   */
  comb?: boolean;
}

export interface AddCheckboxOptions extends Omit<FieldOptions, "font" | "align">, FieldPosition {
  /** Whether it is checked. Defaults to false */
  value?: boolean;
  /** The sign for a checked box. Defaults to `check` */
  mark?: MarkStyle;
}

export interface AddRadioGroupOptions extends Omit<FieldOptions, "font" | "align"> {
  /** The buttons: where each of them is, and the value that the field has if it is on */
  options: ReadonlyArray<FieldPosition & { value: string }>;
  /** The value of the button that is on. Without it, none is */
  value?: string;
  /** The sign for the button that is on. Defaults to `circle` */
  mark?: MarkStyle;
}

export interface AddDropdownOptions extends FieldOptions, FieldPosition {
  /** Texts, or texts that differ from the value that the field gets */
  options: ReadonlyArray<string | FieldOption>;
  /** The value of the option that is chosen. Without it, none is */
  value?: string;
  /** Whether people can type something else. Defaults to false */
  editable?: boolean;
}

export interface AddListFieldOptions extends FieldOptions, FieldPosition {
  /** Texts, or texts that differ from the value that the field gets */
  options: ReadonlyArray<string | FieldOption>;
  /** The values of the options that are chosen. Without it, none is */
  value?: string | readonly string[];
  /** Whether several options can be chosen. Defaults to false */
  multiple?: boolean;
}

export interface AddButtonOptions extends Omit<FieldOptions, "align" | "required">, FieldPosition {
  /** What is written on it. Screen readers say it if there is no `label` */
  text?: string;
  /** What happens when somebody presses it. Without it, nothing does */
  action?: ButtonAction;
  /** Whether it is on printed pages, where nobody can press it. Defaults to true */
  print?: boolean;
}

export interface AddSignatureFieldOptions {
  /** From the left edge, in points. Defaults to 0 */
  x?: number;
  /** From the top edge, in points. Defaults to 0 */
  y?: number;
  /** In points. Defaults to 0 */
  width?: number;
  /** In points. Defaults to 0 */
  height?: number;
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
      BG: fill && [...componentsOf(fill, context)],
      BC: stroke && [...componentsOf(stroke, context)],
      CA: mark && PdfString.ofText(codeOfMark(mark)),
    }),
    BS: new PdfDict({ W: strokeWidth }),
  });
}
