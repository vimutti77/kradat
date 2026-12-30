/** Makes one field of two with the same name, one of which comes from another document. */

import { type PdfDict, PdfName, type PdfRef, type PdfValue, toDict } from "../syntax/values";
import { drawAt, drawCopied, drawForViewer } from "./draw-field";
import { type FieldValue, Flag, type PdfField, textOf } from "./field";
import { addState, addWidget, VALUE_SCRIPTS, withoutField } from "./field-place";
import { takeValue } from "./field-value";
import type { AnyField } from "./fields";
import { valueIn } from "./form-objects";
import { ToggleField } from "./toggle-fields";

/** The copy of a place where the other field is */
export interface CopiedPlace {
  /** The place in the other document */
  from: PdfDict;
  dict: PdfDict;
  ref: PdfRef;
}

/** What makes it another field for the people who fill it in */
const KIND = Flag.multiline | Flag.password | Flag.comb | Flag.editable | Flag.multiple;

/** Why two fields cannot be one. Undefined if they can. */
export function whyNotOne(one: AnyField, other: AnyField): string | undefined {
  if (one.type === "signature" || other.type === "signature") {
    return "one of them is for a signature";
  }

  if (!isSame(kindOf(one), kindOf(other))) {
    return "they are not of the same kind";
  }

  if (!isSame(optionsOf(one), optionsOf(other))) {
    return "they have different options";
  }

  if (!isSame(scriptsOf(one), scriptsOf(other))) {
    return "their scripts are different";
  }

  // One of the values would be lost
  return isEmpty(one.value) || isEmpty(other.value) || isSame(one.value, other.value)
    ? undefined
    : "they have different values";
}

/** What another field has, and gets lost if it becomes one with this one. */
export function lostOf(one: AnyField, other: AnyField): string[] {
  const { label, required, readOnly, resetValue } = other;

  return [
    ...(label && label !== one.label ? [`the label "${label}"`] : []),
    ...(required && !one.required ? ["that it is required"] : []),
    ...(readOnly && !one.readOnly ? ["that nobody can change it"] : []),
    ...(resetValue !== undefined &&
    !isSame(resetValue, one.resetValue) &&
    !takesResetValue(one, other)
      ? ["what it goes back to when somebody empties the form"]
      : []),
  ];
}

/** Whether a field gets what the other one goes back to, together with its value. */
const takesResetValue = (one: PdfField, other: PdfField): boolean =>
  isEmpty(one.value) &&
  !isEmpty(other.value) &&
  one.resetValue === undefined &&
  other.resetValue !== undefined &&
  other.hasResetValue;

/**
 * Let a field be at the places of another one as well.
 *
 * @param places Copies of the places of the other field, in its order
 * @param isDrawn Whether the file says how they look
 * @param copy Copies what belongs to the other document
 */
export function mergeFields(
  field: AnyField,
  other: AnyField,
  places: readonly CopiedPlace[],
  isDrawn: boolean,
  copy: (value: PdfValue) => PdfValue,
): void {
  const { form, node } = field;
  const isNew = isEmpty(field.value) && !isEmpty(other.value);
  const isReset = takesResetValue(field, other);
  const hasOld = isEmpty(other.value) && !isEmpty(field.value);

  for (const { from, dict, ref } of places) {
    withoutField(dict);

    if (field instanceof ToggleField && other instanceof ToggleField) {
      takeOver(field, dict, other, from);
    }

    addWidget(form, node, dict, ref);
  }

  const drawPlaces = () => {
    for (const { dict } of places) {
      drawAt(field, dict);
    }
  };

  if (isNew) {
    drawForViewer(form, () => takeValue(field, other, copy));
  }

  if (isReset) {
    field.dict.set("DV", field.dict.get("V"));
  }

  if (!isDrawn) {
    drawCopied(form, drawPlaces);
  } else if (hasOld) {
    drawForViewer(form, drawPlaces);
  }
}

/** Let the copy of a place of another field, which has the same states, be one of this field. */
function takeOver(field: ToggleField, widget: PdfDict, other: ToggleField, from: PdfDict): void {
  const own = field.sameAs(from, other);

  if (own) {
    renameState(widget, other.stateOf(from), field.stateOf(own));
    addState(field, own);
  }
}

/** Call a state in another way, in a copy of a place. */
function renameState(widget: PdfDict, from: string, to: string): void {
  if (from === to) {
    return;
  }

  const looks = widget.dict("AP")?.clone();

  for (const key of looks?.keys() ?? []) {
    const states = looks?.dict(key)?.clone();

    if (states?.has(from)) {
      states.set(to, states.raw(from)).delete(from);
      looks?.set(key, states);
    }
  }

  widget.set("AP", looks);
  widget.set("AS", PdfName.of(widget.name("AS") === from ? to : "Off"));
}

function kindOf(field: AnyField): unknown[] {
  const flags = valueIn(field.node.chain, "Ff");

  return [
    field.type,
    typeof flags === "number" ? flags & KIND : 0,
    field.type === "text" ? field.maxLength : undefined,
  ];
}

function optionsOf(field: AnyField): readonly unknown[] {
  // The order of buttons is only that of the file
  return field instanceof ToggleField
    ? field.states.sort()
    : "options" in field
      ? field.options
      : [];
}

/** The scripts for the value. A total of one form is not a total of the other. */
const scriptsOf = ({ node: { chain, widgets } }: AnyField): unknown[] =>
  [...VALUE_SCRIPTS].map(key =>
    [...widgets.slice(0, 1), ...chain]
      .map(dict => textOf(toDict(dict.dict("AA")?.get(key))?.get("JS")))
      .find(script => script !== undefined),
  );

export const isEmpty = (value: FieldValue): boolean =>
  value === undefined || value === "" || value === false || (Array.isArray(value) && !value.length);

const isSame = (one: unknown, other: unknown): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

/** Whether a field is only a name for others below it, so that they can be below another one. */
export const isOnlyName = (dict: PdfDict): boolean =>
  dict.keys().every(key => ["T", "TU", "TM", "Kids", "Parent"].includes(key));
