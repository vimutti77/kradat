import { writeDefaultAppearance } from "../annotations/default-appearance";
import { scaleOf } from "../annotations/shapes";
import type { PdfDocument } from "../document/document";
import { type Font, fontsFrom, getStandardFont } from "../fonts/font";
import { toBox } from "../graphics/matrix";
import { PdfError, type Reporter, reportValue, whatIs } from "../syntax/errors";
import { needKind, optionsOf } from "../syntax/options";
import { type DictEntries, PdfDict, PdfName, PdfString } from "../syntax/values";
import { writeAction } from "./button-action";
import type { PdfDropdown, PdfListBox } from "./choice-fields";
import { prepareText } from "./draw-field";
import { fieldSizeOf, type FieldStyle, type FieldValue, quaddingOf, setEntry } from "./field";
import { nameOfFont } from "./field-fonts";
import { prepareValue } from "./field-value";
import { toField } from "./fields";
import { type Form, formOf } from "./form";
import { chainOf, valueIn } from "./form-objects";
import {
  getButton,
  getCheckbox,
  getDropdown,
  getListBox,
  getRadioGroup,
  getSignatureField,
  getTextField,
} from "./get-fields";
import { markStyleOf } from "./marks";
import {
  type AddButtonOptions,
  type AddCheckboxOptions,
  type AddDropdownOptions,
  type AddListBoxOptions,
  type AddRadioGroupOptions,
  type AddSignatureFieldOptions,
  type AddTextFieldOptions,
  addTo,
  checkPosition,
  type FieldOnPage,
  type FieldOptions,
  flagsOf,
  type NamedRadioGroup,
  type NewField,
  newWidget,
  type PlacedChoiceField,
  type PlacedField,
  writeOptions,
} from "./new-field";
import type { PdfButton } from "./push-button";
import { removeField } from "./remove-field";
import type { PdfSignatureField } from "./signature-field";
import type { PdfTextField } from "./text-field";
import { type PdfCheckbox, type PdfRadioGroup, ToggleField } from "./toggle-fields";

/**
 * Add a text field.
 *
 * If the document already has a field with the same name, there is an error during development. In
 * production, there is a warning, and the new field gets a name such as `city (2)`. This applies to
 * all functions that add fields.
 *
 * @example
 * k.addTextField(pdf, { name: "address.city", page, x: 40, y: 40, width: 200, height: 20 }, { value: "Rome" });
 */
export function addTextField(
  pdf: PdfDocument,
  field: PlacedField,
  options: AddTextFieldOptions = {},
): PdfTextField {
  options = optionsOf(options, pdf.context, { password: "no text" });

  const { value = "", multiline, password } = options;
  const maxLength = lengthOf(options.maxLength, pdf.context);
  let { comb } = options;

  if (comb && maxLength === undefined) {
    throw new PdfError("invalid-use", "A field with `comb` needs a `maxLength`");
  }

  // Viewers take no notice of it then (table 228)
  if (comb && (multiline || password)) {
    comb = false;
    reportValue(
      pdf.context,
      `A field with "${multiline ? "multiline" : "password"}" cannot have "comb"`,
      '. Kradat ignores "comb"',
    );
  }

  const name = add(pdf, field.name, options, value, {
    positions: [{ ...field, tag: options.tag }],
    flags: { multiline, password, comb },
    entries: { FT: PdfName.of("Tx"), MaxLen: maxLength },
  });

  return getTextField(pdf, name);
}

/** How many characters a field can have. Undefined for what is no such number. */
function lengthOf(length: number | undefined, reporter: Reporter): number | undefined {
  if (length === undefined || (Number.isInteger(length) && length > 0)) {
    return length;
  }

  reportValue(
    reporter,
    `The maxLength of a field has to be a whole number of at least 1, and cannot be ${length}`,
    ". The field has no limit",
  );

  return undefined;
}

/**
 * Add a checkbox.
 *
 * @example
 * k.addCheckbox(pdf, { name: "news", page, x: 40, y: 40, width: 12, height: 12 }, { value: true });
 */
export function addCheckbox(
  pdf: PdfDocument,
  field: PlacedField,
  options: AddCheckboxOptions = {},
): PdfCheckbox {
  options = optionsOf(options, pdf.context, { value: "not empty" });

  const { value = false } = options;
  const mark = markStyleOf(options.mark, pdf.context) ?? "check";

  const name = add(pdf, field.name, options, value, {
    positions: [{ ...field, tag: options.tag }],
    mark,
    entries: { FT: PdfName.of("Btn") },
  });

  return getCheckbox(pdf, name);
}

/**
 * Add a radio group: buttons of which only one can be on.
 *
 * @param group The name of the field, and its buttons
 */
export function addRadioGroup(
  pdf: PdfDocument,
  group: NamedRadioGroup,
  options: AddRadioGroupOptions = {},
): PdfRadioGroup {
  options = optionsOf(options, pdf.context);

  const { value } = options;
  const mark = markStyleOf(options.mark, pdf.context) ?? "circle";

  needKind(group.options, "list", "options of a radio group");

  const buttons = group.options.map(button => {
    needKind(button?.value, "text", "value of a radio button");

    return optionsOf(button, pdf.context);
  });
  const values = buttons.map(button => button.value);

  if (new Set(values).size !== values.length || values.length === 0) {
    throw new PdfError("invalid-use", "A radio group needs buttons with different values");
  }

  const name = add(pdf, group.name, options, value, {
    isGroup: true,
    positions: buttons,
    mark,
    flags: { radio: true, staysOn: true },
    entries: {
      FT: PdfName.of("Btn"),
      // The states are only numbers, because not all programs know names with other letters
      Opt: values.map(item => PdfString.ofText(item)),
    },
  });

  return getRadioGroup(pdf, name);
}

/**
 * Add a dropdown: a field that opens a list to choose one option from.
 *
 * @example
 * k.addDropdown(pdf, { name: "size", options: ["S", "M", "L"], page, x: 40, y: 40, width: 80, height: 20 });
 */
export function addDropdown(
  pdf: PdfDocument,
  field: PlacedChoiceField,
  options: AddDropdownOptions = {},
): PdfDropdown {
  options = optionsOf(options, pdf.context);

  const { value, editable } = options;

  const name = add(pdf, field.name, options, value, {
    positions: [{ ...field, tag: options.tag }],
    flags: { dropdown: true, editable },
    entries: {
      FT: PdfName.of("Ch"),
      Opt: writeOptions(field.options),
    },
  });

  return getDropdown(pdf, name);
}

/** Add a list box: a field that shows its options as a list. */
export function addListBox(
  pdf: PdfDocument,
  field: PlacedChoiceField,
  options: AddListBoxOptions = {},
): PdfListBox {
  options = optionsOf(options, pdf.context);

  const { value, multiple } = options;

  const name = add(pdf, field.name, options, value, {
    positions: [{ ...field, tag: options.tag }],
    flags: { multiple },
    entries: {
      FT: PdfName.of("Ch"),
      Opt: writeOptions(field.options),
    },
  });

  return getListBox(pdf, name);
}

/** Add a button that does something, such as sending the form */
export function addButton(
  pdf: PdfDocument,
  field: PlacedField,
  options: AddButtonOptions = {},
): PdfButton {
  options = optionsOf(options, pdf.context, { text: "only text" });

  const { text = "", label = text || undefined, action, print = true } = options;

  const name = add(pdf, field.name, { ...options, label }, text, {
    positions: [{ ...field, tag: options.tag }],
    flags: { pushButton: true },
    entries: {
      FT: PdfName.of("Btn"),
      // Looks as if it goes down while somebody presses it
      H: PdfName.of("P"),
      A: action ? writeAction(action, pdf.context) : undefined,
      ...(!print && { F: undefined }),
    },
  });

  return getButton(pdf, name);
}

/**
 * Add a signature field, to sign the document now or later. Without a `width` and a `height`, the
 * field is not visible.
 *
 * @example
 * k.addSignatureField(pdf, { name: "approval", page }, { x: 40, y: 700, width: 200, height: 60 });
 */
export function addSignatureField(
  pdf: PdfDocument,
  field: FieldOnPage,
  options: AddSignatureFieldOptions = {},
): PdfSignatureField {
  options = optionsOf(options, pdf.context);

  const { x = 0, y = 0, width = 0, height = 0, label, tag } = options;

  // All other fields have it there, and TypeScript takes it as well if it comes in a variable
  if (("width" in field || "height" in field) && !(width || height)) {
    reportValue(
      pdf.context,
      "The position and the size of a signature field belong in the options, because the field can be without them",
      ". Nobody can see the field",
    );
  }

  const name = add(pdf, field.name, { label }, undefined, {
    isEmpty: true,
    positions: [{ page: field.page, x, y, width, height, tag }],
    entries: { FT: PdfName.of("Sig") },
  });

  return getSignatureField(pdf, name);
}

/** What fields say that do not want what those above them say (12.7.3.1) */
const nothingAbove = (): DictEntries => ({ Q: 0, Ff: 0, MaxLen: 0, Opt: [], I: [], TI: 0 });

/** Put a new field into the form, and on its pages. Gives the name that it has. */
function add(
  pdf: PdfDocument,
  wanted: string,
  options: FieldOptions,
  value: FieldValue,
  { positions: given, isGroup, isEmpty, mark, flags = {}, entries }: NewField,
): string {
  const { context } = pdf;
  const form = formOf(context);
  const { objects } = form;
  const name = nameFor(form, wanted);
  const parts = name.split(".");
  const positions = given.map(place => ({ ...place, ...toBox(place) }));

  positions.forEach(place => checkPosition(form, place, isEmpty));

  // Before anything is added, because all of this can be a reason to stop
  const widgets = positions.map(place => newWidget(place, options, mark));
  const fonts = isEmpty ? [] : fontsFrom(options.font, context);
  // The sign of a button is a letter of this font
  const [first = getStandardFont("Helvetica")] = mark ? [getStandardFont("ZapfDingbats")] : fonts;
  const [scale = 1, ...scales] = positions.map(({ page }) => scaleOf(page.matrix));
  const text = isEmpty ? {} : textEntries(form, first, options, scale);
  // Buttons that belong together are below their field. Others are the field themselves
  const dict = isGroup ? new PdfDict() : widgets[0];
  const above = objects.parentFor(parts.slice(0, -1));
  const ref = context.objects.add(dict);
  // What fields above it and the form say counts for all below, unless they say something else
  const others = [...(above ? chainOf(above) : []), objects.require()];

  for (const [key, entry] of Object.entries({
    ...entries,
    ...text,
    T: PdfString.ofText(parts[parts.length - 1]),
    TU: options.label === undefined ? undefined : PdfString.ofText(options.label),
    Ff: flagsOf({ readOnly: options.readOnly, required: options.required, ...flags }),
    Parent: above && context.objects.refOf(above),
  })) {
    dict.set(key, entry);
  }

  for (const [key, nothing] of Object.entries(nothingAbove())) {
    if (!dict.has(key) && valueIn(others, key) !== undefined) {
      dict.set(key, nothing);
    }
  }

  // The size of the text counts in units of the page, which can be other ones for the next button
  for (const [i, other] of scales.entries()) {
    if (other !== scale && !isEmpty) {
      widgets[i + 1].set("DA", textEntries(form, first, options, other).DA);
    }
  }

  for (const [i, widget] of widgets.entries()) {
    const { page, tag, width, height } = positions[i];

    if (widget !== dict) {
      widget.set("Parent", ref);
      addTo(dict, "Kids", context.objects.add(widget));
    }

    addTo(page.dict, "Annots", context.objects.refOf(widget));
    objects.placed(widget, page);

    // Signatures that nobody can see are not a part of the page
    if (width > 0 && height > 0) {
      context.tags?.addAnnotation(widget, page, tag);
    }
  }

  addTo(above ?? objects.require(), above ? "Kids" : "Fields", ref);

  const field = toField(form, form.added({ name, chain: chainOf(dict), widgets }));

  if (isEmpty) {
    return name;
  }

  try {
    field.fonts = fonts.length > 0 ? fonts : undefined;

    if (field.type === "button") {
      prepareText(field, { text: String(value) })();
    } else {
      prepareValue(field, value)();
      // What it goes back to when somebody empties the form
      setEntry(
        field,
        "DV",
        value ? dict.get("V") : undefined,
        field.type === "text"
          ? PdfString.ofText("")
          : field instanceof ToggleField
            ? PdfName.of("Off")
            : [],
      );
    }
  } catch (error) {
    removeField(pdf, field);
    throw error;
  }

  return name;
}

/** @param scale How long a point is on the page */
function textEntries({ objects }: Form, font: Font, style: FieldStyle, scale: number): DictEntries {
  const { fontSize: size, color = "#000", align } = style;
  const { context } = objects;

  return {
    DA: writeDefaultAppearance(
      { font: nameOfFont(objects, font), size: fieldSizeOf(size, context) * scale, color },
      context,
    ),
    Q: quaddingOf(align, context) || undefined,
  };
}

/**
 * The name that a new field gets: the one that the caller wants, or one with a number if that is taken. A
 * field with a value cannot have others below it, so `a.b` is taken by `a` as well.
 */
function nameFor({ objects, index }: Form, wanted: string): string {
  const parts = typeof wanted === "string" ? wanted.split(".") : [""];

  if (parts.includes("")) {
    throw new PdfError("invalid-use", `The name of a field cannot be ${whatIs(wanted)}`);
  }

  const { nodes, byName, parents } = index;
  let taken: string | undefined;
  let name = "";

  for (const [i, part] of parts.entries()) {
    const isTaken = (known: string): boolean => {
      // Some of the names above others can be gone, and most new names are none of them
      const isAbove = i === parts.length - 1 && parents.has(known);
      const other = byName.has(known)
        ? known
        : isAbove && [...nodes].find(node => node.name.startsWith(`${known}.`))?.name;

      taken ??= other || undefined;

      return Boolean(other);
    };
    const full = i === 0 ? part : `${name}.${part}`;

    name = full;

    for (let number = 2; isTaken(name); number++) {
      name = `${full} (${number})`;
    }
  }

  if (taken !== undefined) {
    reportValue(
      objects.context,
      `The document already has a field "${taken}"`,
      `. The new field is called "${name}"`,
    );
  }

  return name;
}
