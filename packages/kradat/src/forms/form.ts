import { writeDefaultAppearance } from "../annotations/default-appearance";
import type { DocumentContext } from "../document/context";
import type { PdfPage } from "../document/page";
import { Font } from "../fonts/font";
import type { FontChoice } from "../graphics/text-layout";
import { PdfError } from "../syntax/errors";
import { deref, type DictEntries, PdfDict, PdfName, PdfString } from "../syntax/values";
import { PdfDropdown, PdfListField } from "./choice-fields";
import { type FieldStyle, type FieldValue, fontsOf } from "./field";
import { type AnyField, setValue, toField } from "./fields";
import { FormObjects } from "./form-objects";
import {
  addTo,
  type CheckboxOptions,
  type DropdownOptions,
  type FieldOptions,
  type FieldPosition,
  flagsOf,
  type ListFieldOptions,
  type NewField,
  newWidget,
  type RadioGroupOptions,
  type SignatureFieldOptions,
  type TextFieldOptions,
  writeOptions,
} from "./new-field";
import { PdfSignatureField } from "./signature-field";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A class for fields */
type Kind<T extends AnyField> = abstract new (...args: never[]) => T;

/** The form of a document: all of its fields, on all pages. */
export class PdfForm implements Iterable<AnyField> {
  /**
   * Fonts for letters that the font of a field does not have. Set it before you fill a form with
   * Thai, for example, whose fields are for Latin letters only.
   */
  fonts: readonly FontChoice[] = [];

  /** @internal */
  readonly objects: FormObjects;
  /** @internal */
  isOutdated = false;
  private known: { fields: AnyField[]; byName: Map<string, AnyField> } | undefined;
  private readonly fieldOf = new WeakMap<PdfDict, AnyField>();
  private isChanging = false;

  /** @internal */
  constructor(context: DocumentContext) {
    this.objects = new FormObjects(context);
  }

  get size(): number {
    return this.fields.length;
  }

  [Symbol.iterator](): Iterator<AnyField> {
    return this.fields[Symbol.iterator]();
  }

  /** The field with a name, or undefined. */
  get(name: string): AnyField | undefined {
    return this.index.byName.get(name);
  }

  has(name: string): boolean {
    return this.index.byName.has(name);
  }

  /** The text field with a name. Like the methods for other kinds, it throws if there is none. */
  textField(name: string): PdfTextField {
    return this.need(name, "text", PdfTextField);
  }

  checkbox(name: string): PdfCheckbox {
    return this.need(name, "checkbox", PdfCheckbox);
  }

  radioGroup(name: string): PdfRadioGroup {
    return this.need(name, "radio", PdfRadioGroup);
  }

  dropdown(name: string): PdfDropdown {
    return this.need(name, "dropdown", PdfDropdown);
  }

  listField(name: string): PdfListField {
    return this.need(name, "list", PdfListField);
  }

  signatureField(name: string): PdfSignatureField {
    return this.need(name, "signature", PdfSignatureField);
  }

  /** The values of all fields that can have one, by their names. */
  get values(): Record<string, FieldValue> {
    return Object.fromEntries(
      this.fields
        .filter(({ type }) => type !== "button" && type !== "signature")
        .map(({ name, value }) => [name, value]),
    );
  }

  /**
   * Fill in several fields by their names: texts, `true` and `false` for check boxes, the value of
   * an option for fields with options, and `undefined` to clear a field.
   */
  fill(values: Readonly<Record<string, FieldValue>>): void {
    const fields = Object.entries(values).map(([name, value]) => {
      const field = this.get(name);

      if (!field) {
        throw this.unknown(name);
      }

      return { field, value };
    });

    for (const { field, value } of fields) {
      setValue(field, value);
    }
  }

  /**
   * Make what the fields look like a part of the pages, so that nobody can change them. After that,
   * the document has no form.
   */
  flatten(): void {
    for (const field of this.fields) {
      field.flatten();
    }

    this.objects.catalog?.delete("AcroForm");
    this.removed();
  }

  /** Add a field for text. A dot in the name puts it below another one, as in `address.city`. */
  addTextField(name: string, options: TextFieldOptions): PdfTextField {
    const { value = "", multiline, password, maxLength, comb } = options;

    if (comb && maxLength === undefined) {
      throw new PdfError("invalid-use", "A field with cells needs a maxLength");
    }

    this.add(name, options, value, {
      positions: [options],
      flags: { multiline, password, comb },
      entries: { FT: PdfName.of("Tx"), MaxLen: maxLength },
    });

    return this.textField(name);
  }

  addCheckbox(name: string, options: CheckboxOptions): PdfCheckbox {
    const { value = false, mark = "check" } = options;

    this.add(name, options, value, {
      positions: [options],
      mark,
      entries: { FT: PdfName.of("Btn") },
    });

    return this.checkbox(name);
  }

  /** Add buttons of which only one can be on. */
  addRadioGroup(name: string, options: RadioGroupOptions): PdfRadioGroup {
    const { value, mark = "circle" } = options;
    const values = options.options.map(option => option.value);

    if (new Set(values).size !== values.length || values.length === 0) {
      throw new PdfError("invalid-use", "Radio buttons need values that differ from each other");
    }

    this.add(name, options, value, {
      isGroup: true,
      positions: options.options,
      mark,
      flags: { radio: true, staysOn: true },
      entries: {
        FT: PdfName.of("Btn"),
        // The states are only numbers, because not all programs know names with other letters
        Opt: values.map(item => PdfString.ofText(item)),
      },
    });

    return this.radioGroup(name);
  }

  /** Add a field that opens a list to choose one option from. */
  addDropdown(name: string, options: DropdownOptions): PdfDropdown {
    const { value, editable } = options;

    this.add(name, options, value, {
      positions: [options],
      flags: { dropdown: true, editable },
      entries: {
        FT: PdfName.of("Ch"),
        Opt: writeOptions(options.options),
      },
    });

    return this.dropdown(name);
  }

  /** Add a field that shows its options as a list. */
  addListField(name: string, options: ListFieldOptions): PdfListField {
    const { value, multiple } = options;

    this.add(name, options, value, {
      positions: [options],
      flags: { multiple },
      entries: {
        FT: PdfName.of("Ch"),
        Opt: writeOptions(options.options),
      },
    });

    return this.listField(name);
  }

  /** Add a field to sign the document in, now or later. */
  addSignatureField(name: string, options: SignatureFieldOptions): PdfSignatureField {
    const { x = 0, y = 0, width = 0, height = 0, page, label, tag } = options;

    this.add(name, { label }, undefined, {
      isEmpty: true,
      positions: [{ page, x, y, width, height, tag }],
      entries: { FT: PdfName.of("Sig") },
    });

    return this.signatureField(name);
  }

  /** @internal */
  change(): void {
    this.objects.dropXfa();

    const { context, dict } = this.objects;

    // Viewers would draw all fields again, with fonts of their own
    if (!this.isChanging && dict?.bool("NeedAppearances")) {
      this.isChanging = true;
      this.isOutdated = true;
      dict.delete("NeedAppearances");

      const { missing } = context;

      // The viewer may know the letters that the fonts do not have
      context.missing = "throw";

      try {
        for (const field of this.fields) {
          field.redraw();
        }
      } catch (error) {
        if (!(error instanceof PdfError)) {
          throw error;
        }

        dict.set("NeedAppearances", true);
      } finally {
        context.missing = missing;
        this.isChanging = false;
      }
    }
  }

  /** @internal */
  removed(): void {
    this.known = undefined;
    this.objects.moved();
  }

  /** @internal Remove the fields that are at one of these places, with all others that they have. */
  removeAt(places: ReadonlySet<PdfDict>): void {
    for (const field of [...this]) {
      if (field.node.widgets.some(widget => places.has(widget))) {
        field.remove();
      }
    }
  }

  /** @internal Take a page out of the form, because it is removed from the document. */
  leavePage(page: PdfPage): void {
    this.leave(widget => this.objects.pageOf(widget) === page);
  }

  /** @internal Take places of fields out of the form. A field goes with the last one. */
  leave(isGone: (widget: PdfDict) => boolean): void {
    for (const { node } of this.fields) {
      const left = node.widgets.filter(widget => !isGone(widget));

      if (left.length === node.widgets.length) {
        continue;
      }

      if (left.length === 0) {
        this.objects.remove(node);
      } else {
        const kids = node.chain[0].array("Kids") ?? [];

        node.chain[0].set(
          "Kids",
          kids.filter(item => {
            const kid = deref(item);

            return !(kid instanceof PdfDict && node.widgets.includes(kid) && !left.includes(kid));
          }),
        );
      }
    }

    this.removed();
  }

  private get fields(): readonly AnyField[] {
    return this.index.fields;
  }

  private get index() {
    if (!this.known) {
      const fields = this.objects.nodes().map(node => {
        const [dict] = node.chain;
        const known = this.fieldOf.get(dict);
        const field = known ?? toField(this, node);

        // It can have other places than before
        field.node = node;
        this.fieldOf.set(dict, field);

        return field;
      });
      const byName = new Map<string, AnyField>();

      for (const field of fields) {
        if (!byName.has(field.name)) {
          byName.set(field.name, field);
        }
      }

      this.known = { fields, byName };
    }

    return this.known;
  }

  private need<T extends AnyField>(name: string, type: T["type"], kind: Kind<T>): T {
    const field = this.get(name);

    if (!field) {
      throw this.unknown(name);
    }

    if (!(field instanceof kind)) {
      throw new PdfError("invalid-use", `The field "${name}" is a ${field.type}, not a ${type}`);
    }

    return field;
  }

  private unknown(name: string): PdfError {
    const names = [...this.index.byName.keys()];
    const shown = names.slice(0, 20).map(other => `"${other}"`);

    return new PdfError(
      "invalid-use",
      names.length === 0
        ? "The document has no form fields"
        : `There is no field "${name}", only ${shown.join(", ")}` +
            (names.length > shown.length ? ` and ${names.length - shown.length} more` : ""),
    );
  }

  private textEntries(style: FieldStyle): DictEntries {
    const { size, color = "#000", align } = style;
    const [first = Font.standard("Helvetica")] = fontsOf(style);

    return {
      DA: writeDefaultAppearance({
        font: this.objects.nameOfFont(first),
        size: size === undefined || size === "auto" ? 0 : size,
        color,
      }),
      Q: { left: undefined, center: 1, right: 2 }[align ?? "left"],
    };
  }

  /** Put a new field into the form, and on its pages. */
  private add(
    name: string,
    options: FieldOptions,
    value: FieldValue,
    { positions, isGroup, isEmpty, mark, flags = {}, entries }: NewField,
  ): void {
    const { objects } = this;
    const { context } = objects;
    const parts = name.split(".");

    this.checkName(name);
    positions.forEach(place => this.checkPosition(place, isEmpty));

    const widgets = positions.map(place => newWidget(place, options, mark));
    // Buttons that belong together are below their field. Others are the field themselves
    const field = isGroup ? new PdfDict() : widgets[0];
    const above = objects.parentFor(parts.slice(0, -1));
    const ref = context.objects.add(field);

    for (const [key, value] of Object.entries({
      ...entries,
      // The sign of a button is a letter of this font
      ...(!isEmpty && this.textEntries(mark ? { ...options, font: "ZapfDingbats" } : options)),
      T: PdfString.ofText(parts[parts.length - 1]),
      TU: options.label === undefined ? undefined : PdfString.ofText(options.label),
      Ff: flagsOf({ readOnly: options.readOnly, required: options.required, ...flags }),
      Parent: above && context.objects.refOf(above),
    })) {
      field.set(key, value);
    }

    for (const [i, widget] of widgets.entries()) {
      const { page, tag, width, height } = positions[i];

      if (widget !== field) {
        widget.set("Parent", ref);
        addTo(field, "Kids", context.objects.add(widget));
      }

      addTo(page.dict, "Annots", context.objects.refOf(widget));

      // Signatures that nobody can see are not a part of the page
      if (width > 0 && height > 0) {
        context.tags?.addAnnotation(widget, page, tag);
      }
    }

    addTo(above ?? objects.require(), above ? "Kids" : "Fields", ref);
    objects.moved();
    this.removed();

    const added = this.get(name);

    if (!added || isEmpty) {
      return;
    }

    try {
      added.useFonts(fontsOf(options));
      setValue(added, value);
    } catch (error) {
      added.remove();
      throw error;
    }
  }

  private checkName(name: string): void {
    if (name.split(".").includes("")) {
      throw new PdfError("invalid-use", `Not a name for a field: "${name}"`);
    }

    for (const { name: other } of this.fields) {
      // A field with a value cannot have others below it
      if (`${other}.`.startsWith(`${name}.`) || `${name}.`.startsWith(`${other}.`)) {
        throw new PdfError("invalid-use", `The document has a field "${other}" already`);
      }
    }
  }

  private checkPosition({ page, width, height, tag }: FieldPosition, canBeEmpty = false): void {
    if (!this.objects.context.pages().includes(page)) {
      throw new PdfError("foreign-object", "The page is not in this document");
    }

    if (!(width > 0 && height > 0) && !(canBeEmpty && width === 0 && height === 0)) {
      throw new PdfError("invalid-use", `A field cannot be ${width} × ${height}`);
    }

    if (tag) {
      this.objects.context.tags?.own(tag);
    }
  }
}
