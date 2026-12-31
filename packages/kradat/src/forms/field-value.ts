/** Sets the values of form fields. */

import { PdfError } from "../syntax/errors";
import { formatNumber } from "../syntax/serialize";
import { PdfString, type PdfValue } from "../syntax/values";
import type { FieldOption, PdfDropdown, PdfListBox } from "./choice-fields";
import {
  isOnlyInFile,
  listContent,
  type NewLook,
  optionContent,
  prepareWrite,
  setState,
  textContent,
} from "./draw-field";
import { type FieldValue, setEntry } from "./field";
import type { AnyField } from "./fields";
import { valueIn } from "./form-objects";
import { plainNumber } from "./number-format";
import type { PdfTextField } from "./text-field";
import type { PdfRadioGroup } from "./toggle-fields";

const hasOption = ({ options }: PdfRadioGroup | PdfDropdown | PdfListBox, value: string) =>
  options.some(option => option.value === value);

/**
 * Get what sets a value of any type, and complain if it is not one for the field, before anything changes. What
 * viewers and web pages send is also one: "Off" or an empty text if nothing is chosen, and the state of a check box.
 *
 * @param look How it is to look from now on, if that is not as before
 */
export function prepareValue(
  field: AnyField,
  value: FieldValue | number,
  look?: NewLook,
): () => void {
  const wrong = (expected: string) =>
    new PdfError(
      "invalid-use",
      `The field "${field.name}" is a ${field.type}. Its value has to be ${expected}`,
    );

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new PdfError("invalid-use", `The field "${field.name}" cannot be ${value}`);
    }

    // Check boxes have none, although their value in the file can be `1`
    if (field.type !== "checkbox") {
      return prepareValue(field, formatNumber(value), look);
    }
  }

  switch (field.type) {
    case "checkbox": {
      const isOff = value === undefined || value === "" || value === "Off";

      if (
        !isOff &&
        typeof value !== "boolean" &&
        !(typeof value === "string" && field.isOn(value))
      ) {
        throw wrong("true or false");
      }

      const [widget = field.dict] = field.node.widgets;

      return () =>
        setState(field, isOff || value === false ? undefined : field.stateOf(widget), !!look);
    }

    case "list":
      if (typeof value === "boolean" || typeof value === "number") {
        throw wrong("a text or a list of texts");
      }

      return prepareChoices(
        field,
        value === undefined || (value === "" && !hasOption(field, value))
          ? []
          : Array.isArray(value)
            ? value
            : // Without TypeScript, it can be anything, and then no option is called like that
              [String(value)],
        look,
      );
    case "text":
    case "radio":
    case "dropdown": {
      if (value !== undefined && typeof value !== "string") {
        throw wrong("a text");
      }

      if (field.type === "text") {
        return prepareText(field, value ?? "", look);
      }

      const isNothing = value === "" || (value === "Off" && field.type === "radio");
      const chosen = isNothing && !hasOption(field, value) ? undefined : value;

      return field.type === "radio"
        ? prepareButton(field, chosen, look)
        : prepareChoice(field, chosen, look);
    }

    default:
      if (value !== undefined && value !== "") {
        throw new PdfError(
          "invalid-use",
          field.type === "button"
            ? `The field "${field.name}" cannot have a value`
            : `The field "${field.name}" can only be signed`,
        );
      }

      return () => {};
  }
}

function prepareText(field: PdfTextField, value: string, look: NewLook | undefined): () => void {
  const { maxLength } = field;
  const text = toStored(field, value);
  const isSame = value === field.value;

  // Files can have a longer one, which can be written back
  if (!isSame && maxLength !== undefined && Array.from(text).length > maxLength) {
    throw new PdfError(
      "invalid-use",
      `The field "${field.name}" can have up to ${maxLength} characters, not ${Array.from(text).length}`,
    );
  }

  return isSame && !look && !field.isPassword && isOnlyInFile(field, text)
    ? () => {}
    : prepareWrite(
        field,
        text === "" ? undefined : PdfString.ofText(text),
        textContent(field, text, look),
      );
}

/** If the form shows a text as a number, viewers calculate with it, so it has to be one that they can read */
function toStored(field: PdfTextField, value: string): string {
  const { chain, widgets } = field.node;

  if (field.isPassword) {
    return value;
  }

  for (const widget of [...widgets, chain[0]]) {
    const number = plainNumber(value, field.scriptOf(widget));

    if (number !== undefined) {
      return number;
    }
  }

  return value;
}

function prepareChoice(
  field: PdfDropdown,
  text: string | undefined,
  look: NewLook | undefined,
): () => void {
  const isSame = text !== undefined && text === field.value;
  // Another option can have the same value as the one that is chosen
  const [at = -1] =
    text === undefined ? [] : [...(isSame ? field.chosenPlaces : []), ...field.placesOf([text])];
  const option: Readonly<FieldOption> | undefined = field.options[at];

  // Files can have a value that is none of the options. It can be written back
  if (text !== undefined && !option && !field.editable && !isSame) {
    throw unknownOption(field, text);
  }

  const value = option?.value ?? text;
  const shown = option?.label ?? text ?? "";

  if (isSame && !look && isOnlyInFile(field, shown)) {
    return () => {};
  }

  const write = prepareWrite(
    field,
    value === undefined ? undefined : PdfString.ofText(value),
    optionContent(field, shown, look),
  );

  return () => {
    write();
    setNumbers(field, [at]);
  };
}

function prepareChoices(
  field: PdfListBox,
  texts: readonly string[],
  look: NewLook | undefined,
): () => void {
  const before = field.value;
  const isSame = texts.length === before.length && texts.every((text, i) => text === before[i]);

  // Files can have more, which can be written back
  if (!isSame && texts.length > 1 && !field.multiple) {
    throw new PdfError("invalid-use", `The field "${field.name}" can have only one option`);
  }

  const { options } = field;
  const old = new Set(before);
  const places = field.placesOf(texts);
  const values = places.map((at, i) => {
    // As in a dropdown
    if (at === -1 && !old.has(texts[i])) {
      throw unknownOption(field, texts[i]);
    }

    return PdfString.ofText(at === -1 ? texts[i] : options[at].value);
  });
  const chosen = isSame ? field.chosenPlaces : places;

  if (isSame && !look && isOnlyInFile(field, options.map(({ label }) => label).join(""))) {
    return () => {};
  }

  const write = prepareWrite(
    field,
    values.length > 1 ? values : values[0],
    listContent(field, chosen, look),
  );

  return () => {
    write();
    setNumbers(field, chosen);
  };
}

function prepareButton(
  field: PdfRadioGroup,
  value: string | undefined,
  look: NewLook | undefined,
): () => void {
  // Files can have a value that no button has. It can be written back
  const state =
    value === undefined
      ? undefined
      : value === field.value
        ? field.state
        : field.stateOf(field.buttonFor(value));

  return () => setState(field, state, !!look);
}

function unknownOption(field: PdfDropdown | PdfListBox, text: string): PdfError {
  const names = field.options.map(({ value }) => `"${value}"`);

  return new PdfError(
    "invalid-use",
    `The field "${field.name}" has no option "${text}", only ${names.join(", ") || "none at all"}`,
  );
}

/**
 * Viewers find options with the same value apart by their numbers (Table 231).
 *
 * @param chosen Where they are. -1 for a value that is none of them
 */
function setNumbers(field: PdfDropdown | PdfListBox, chosen: readonly number[]): void {
  const numbers = [...new Set(chosen)].filter(at => at !== -1).toSorted((a, b) => a - b);

  setEntry(field, "I", numbers.length > 0 ? numbers : undefined, []);
}

/** Take the value of another field, also if it is none that somebody could choose here. A text is not drawn yet. */
export function takeValue(
  field: AnyField,
  other: AnyField,
  copy: (value: PdfValue) => PdfValue,
): void {
  const isToggle = field.type === "checkbox" || field.type === "radio";

  if (isToggle && (other.type === "checkbox" || other.type === "radio")) {
    const { state } = other;
    const from = other.node.widgets.find(widget => other.stateOf(widget) === state);
    const own = from && field.sameAs(from, other);

    setState(field, own ? field.stateOf(own) : state);

    return;
  }

  for (const key of ["V", "I", "RV"]) {
    const value = valueIn(other.node.chain, key);

    setEntry(
      field,
      key,
      value === undefined ? undefined : copy(value),
      field.type === "text" ? PdfString.ofText("") : [],
    );
  }
}
