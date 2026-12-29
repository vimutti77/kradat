import { drawAppearance } from "../annotations/appearance";
import { writeDefaultAppearance } from "../annotations/default-appearance";
import type { DocumentContext } from "../document/context";
import type { PdfPage } from "../document/page";
import { Font } from "../fonts/font";
import type { FontChoice } from "../graphics/text-layout";
import { PdfError } from "../syntax/errors";
import { deref, type DictEntries, PdfDict, PdfName, PdfString } from "../syntax/values";
import { writeAction } from "./button-action";
import { PdfDropdown, PdfListField } from "./choice-fields";
import { fieldSizeOf, type FieldStyle, type FieldValue, fontsOf } from "./field";
import { type AnyField, setValue, toField } from "./fields";
import { chainOf, type FieldNode, FormObjects } from "./form-objects";
import {
  addTo,
  type ButtonOptions,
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
import { PdfPushButton } from "./push-button";
import { PdfSignatureField } from "./signature-field";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A class for fields */
type Kind<T extends AnyField> = abstract new (...args: never[]) => T;

/** What the form knows of its fields. It is made once, and then goes along with the changes */
interface Index {
  fields: Set<AnyField>;
  byName: Map<string, AnyField>;
  /** The names that others are below. Some of them can be gone */
  parents: Set<string>;
  /** Whether the fields have the order of the file, and not new ones at the end */
  isSorted: boolean;
}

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
  private known: Index | undefined;
  private readonly fieldOf = new WeakMap<PdfDict, AnyField>();
  private isChanging = false;

  /** @internal */
  constructor(context: DocumentContext) {
    this.objects = new FormObjects(context);
  }

  /** How many fields there are. */
  get size(): number {
    return this.index.fields.size;
  }

  [Symbol.iterator](): Iterator<AnyField> {
    return this.fields[Symbol.iterator]();
  }

  /**
   * The field with a name, or undefined.
   *
   * @param name The full name, with a dot between its parts, such as `address.city`
   */
  get(name: string): AnyField | undefined {
    return this.index.byName.get(name);
  }

  /** Whether there is a field with this name. */
  has(name: string): boolean {
    return this.index.byName.has(name);
  }

  /** The text field with a name. Like the methods for other kinds, it throws if there is none. */
  textField(name: string): PdfTextField {
    return this.need(name, "text", PdfTextField);
  }

  /** The check box with a name. */
  checkbox(name: string): PdfCheckbox {
    return this.need(name, "checkbox", PdfCheckbox);
  }

  /** The radio buttons with a name. */
  radioGroup(name: string): PdfRadioGroup {
    return this.need(name, "radio", PdfRadioGroup);
  }

  /** The dropdown with a name. */
  dropdown(name: string): PdfDropdown {
    return this.need(name, "dropdown", PdfDropdown);
  }

  /** The list with a name. */
  listField(name: string): PdfListField {
    return this.need(name, "list", PdfListField);
  }

  /** The button with a name. */
  button(name: string): PdfPushButton {
    return this.need(name, "button", PdfPushButton);
  }

  /** The field for a signature with a name. */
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
   *
   * @param values Such as `{ name: "Mali", agree: true }`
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
    const { fields } = this;
    const pages = new Map<PdfPage, Map<PdfDict, AnyField>>();

    for (const field of fields) {
      for (const { page, dict } of field.finish()) {
        pages.set(page, (pages.get(page) ?? new Map()).set(dict, field));
      }
    }

    for (const [page, widgets] of pages) {
      // Those that come later on the page cover the others, whatever the order in the form is
      for (const item of page.dict.array("Annots") ?? []) {
        const dict = deref(item);
        const field = dict instanceof PdfDict && widgets.get(dict);

        if (field) {
          drawAppearance(page, dict, () => field.flatTag(dict));
          widgets.delete(dict);
        }
      }

      // Some files name a page for a field that the page does not know
      for (const [dict, field] of widgets) {
        drawAppearance(page, dict, () => field.flatTag(dict));
      }
    }

    for (const field of fields) {
      field.remove();
    }

    this.objects.catalog?.delete("AcroForm");
    this.changedAll();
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

  /** Add a box that people can check. */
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

  /** Add a button that does something, such as sending the form. */
  addButton(name: string, options: ButtonOptions): PdfPushButton {
    const { text = "", label = text || undefined, action, print = true } = options;

    this.add(name, { ...options, label }, text, {
      positions: [options],
      flags: { pushButton: true },
      entries: {
        FT: PdfName.of("Btn"),
        // Looks as if it goes down while somebody presses it
        H: PdfName.of("P"),
        A: action && writeAction(action, this.objects.context),
        ...(!print && { F: undefined }),
      },
    });

    return this.button(name);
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

    // Viewers would draw all fields again, with fonts of their own
    if (!this.isChanging && this.objects.isLeftToViewer) {
      this.isOutdated = true;
      this.objects.isLeftToViewer = false;
      this.draw(this.fields);
    }
  }

  /**
   * @internal Draw fields that come from a document that leaves this to the viewer. If this one said
   * so as well, the viewer would draw all of its other fields again.
   */
  drawCopied(nodes: readonly FieldNode[]): void {
    const { isOutdated } = this;

    // Only these are. The others keep what the file draws, also if they are changed later
    this.isOutdated = true;
    this.draw(nodes.map(node => toField(this, node)));
    this.isOutdated = isOutdated;
  }

  /** Draw fields for the viewer, or leave all to it if that is not possible. */
  private draw(fields: readonly AnyField[]): void {
    const { context } = this.objects;

    this.isChanging = true;
    // The viewer may know the letters that the fonts do not have
    context.isStrict = true;

    try {
      for (const field of fields) {
        field.redraw();
      }
    } catch (error) {
      if (!(error instanceof PdfError)) {
        throw error;
      }

      this.objects.isLeftToViewer = true;
    } finally {
      context.isStrict = false;
      this.isChanging = false;
    }
  }

  /** @internal Forget what is known, after changes that can be anywhere in the form. */
  changedAll(): void {
    this.known = undefined;
    this.objects.moved();
  }

  /**
   * @internal Remove the fields that are at one of these places, with all others that they have, so that
   * nobody can find what was there.
   */
  removeAt(places: ReadonlySet<PdfDict>): void {
    // It has the text of the pages once more
    this.objects.dropXfa();

    for (const field of places.size > 0 ? [...this] : []) {
      if (field.node.widgets.some(widget => places.has(widget))) {
        field.remove();
      }
    }
  }

  /** @internal */
  removed({ name, chain, widgets }: FieldNode): void {
    const { known } = this;
    const field = this.fieldOf.get(chain[0]);
    const kids = chain[0].array("Kids") ?? [];

    if (!known || !field || !known.fields.has(field)) {
      return;
    }

    if (known.fields.size === known.byName.size && kids.length <= widgets.length) {
      known.fields.delete(field);
      known.byName.delete(name);
    } else {
      // In damaged files, another field can have the same name, or can be below this one
      this.changedAll();
    }
  }

  /** @internal Take a page out of the form, because it is removed from the document. */
  leavePage(page: PdfPage): void {
    const onPage = new Set((page.dict.array("Annots") ?? []).map(deref));

    this.leave(widget => onPage.has(widget) && this.objects.pageOf(widget) === page);
  }

  /** @internal Take places of fields out of the form. A field goes with the last one. */
  leave(isGone: (widget: PdfDict) => boolean): void {
    for (const { node } of [...this.index.fields]) {
      const left = node.widgets.filter(widget => !isGone(widget));

      if (left.length === node.widgets.length) {
        continue;
      }

      if (left.length === 0) {
        this.objects.remove(node);
        this.removed(node);
      } else {
        const kids = node.chain[0].array("Kids") ?? [];

        node.chain[0].set(
          "Kids",
          kids.filter(item => {
            const kid = deref(item);

            return !(kid instanceof PdfDict && node.widgets.includes(kid) && !left.includes(kid));
          }),
        );
        node.widgets = left;
      }
    }
  }

  /** All fields in the order of the file. */
  private get fields(): readonly AnyField[] {
    if (this.known?.isSorted === false) {
      this.known = undefined;
    }

    return [...this.index.fields];
  }

  private get index(): Index {
    if (!this.known) {
      this.known = { fields: new Set(), byName: new Map(), parents: new Set(), isSorted: true };

      for (const node of this.objects.nodes()) {
        this.remember(node, this.known);
      }
    }

    return this.known;
  }

  private remember(node: FieldNode, { fields, byName, parents }: Index): AnyField {
    const { name, chain } = node;
    const field = this.fieldOf.get(chain[0]) ?? toField(this, node);

    // It can have other places than before
    field.node = node;
    this.fieldOf.set(chain[0], field);
    fields.add(field);

    if (!byName.has(name)) {
      byName.set(name, field);
    }

    for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
      parents.add(name.slice(0, dot));
    }

    return field;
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
    const { size = "auto", color = "#000", align } = style;
    const { context } = this.objects;
    const [first = Font.standard("Helvetica")] = fontsOf(style);

    return {
      DA: writeDefaultAppearance(
        { font: this.objects.nameOfFont(first), size: fieldSizeOf(size, context), color },
        context,
      ),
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
      objects.placed(widget, page);

      // Signatures that nobody can see are not a part of the page
      if (width > 0 && height > 0) {
        context.tags?.addAnnotation(widget, page, tag);
      }
    }

    addTo(above ?? objects.require(), above ? "Kids" : "Fields", ref);

    const { index } = this;
    const added = this.remember({ name, chain: chainOf(field), widgets }, index);

    index.isSorted = false;

    if (isEmpty) {
      return;
    }

    try {
      added.useFonts(fontsOf(options));

      if (added.type === "button") {
        added.text = String(value);
      } else {
        setValue(added, value);
        // What it goes back to when somebody empties the form
        field.set("DV", value ? field.get("V") : undefined);
      }
    } catch (error) {
      added.remove();
      throw error;
    }
  }

  private checkName(name: string): void {
    if (name.split(".").includes("")) {
      throw new PdfError("invalid-use", `Not a name for a field: "${name}"`);
    }

    const { fields, byName, parents } = this.index;
    const above = name.split(".").map((_, i, parts) => parts.slice(0, i + 1).join("."));

    // Most names are good, and that is quick to see
    if (!parents.has(name) && !above.some(other => byName.has(other))) {
      return;
    }

    for (const { name: other } of fields) {
      // A field with a value cannot have others below it
      if (`${other}.`.startsWith(`${name}.`) || `${name}.`.startsWith(`${other}.`)) {
        throw new PdfError("invalid-use", `The document has a field "${other}" already`);
      }
    }
  }

  private checkPosition({ page, width, height, tag }: FieldPosition, canBeEmpty = false): void {
    if (!this.objects.context.list.pages.includes(page)) {
      throw new PdfError("foreign-object", "The page is not in this document");
    }

    if (!(width > 0 && height > 0) && !(canBeEmpty && width === 0 && height === 0)) {
      throw new PdfError("invalid-use", `A field cannot be ${width} × ${height}`);
    }

    if (tag) {
      this.objects.context.tags?.checkAnnotation(tag);
    }
  }
}
