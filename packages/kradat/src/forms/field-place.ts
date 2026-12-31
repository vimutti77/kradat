/** One field at several places (ISO 32000-1, 12.7.3.1): each of them is an annotation below the field. */

import { writeDefaultAppearance } from "../annotations/default-appearance";
import { scaleOf } from "../annotations/shapes";
import type { DocumentContext } from "../document/context";
import type { PdfPage } from "../document/page";
import type { Color } from "../graphics/color";
import { type Box, toBox } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { PdfError } from "../syntax/errors";
import { needKind, optionsOf } from "../syntax/options";
import {
  deref,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfStream,
  type PdfValue,
  toDict,
} from "../syntax/values";
import type { PdfDropdown, PdfListBox } from "./choice-fields";
import { drawAt } from "./draw-field";
import {
  type FieldPlace,
  fieldSizeOf,
  type FieldStyle,
  Flag,
  placeOf,
  quaddingOf,
  setFlag,
} from "./field";
import type { FieldAlign } from "./field-text";
import type { AnyField } from "./fields";
import type { Form } from "./form";
import type { FieldNode } from "./form-objects";
import { readFrame, scaleEdge } from "./frame";
import { addTo, checkPosition, newWidget } from "./new-field";
import type { PdfButton } from "./push-button";
import type { PdfSignatureField } from "./signature-field";
import type { PdfTextField } from "./text-field";
import { type PdfCheckbox, type PdfRadioGroup, ToggleField } from "./toggle-fields";
import { copyPicture } from "./widget-look";

/** Another place for a field */
export interface NewFieldPlace extends Box {
  /** The page of the new place */
  page: PdfPage;
}

/** Another place for one of the buttons of a radio group */
export interface NewRadioPlace extends NewFieldPlace {
  /** The value of the button. The group must already have a button with this value */
  value: string;
}

/** The differences between a place and the first place of its field */
export interface AddFieldPlaceOptions extends Omit<FieldStyle, "font"> {
  /**
   * The font size in points, or `auto` for the largest size that fits. Defaults to that of the
   * first place
   */
  fontSize?: number | "auto";
  /** The color of the text. Defaults to that of the first place */
  color?: Color;
  /** The alignment of the text. Defaults to that of the first place */
  align?: FieldAlign;
  /**
   * The tag that the place belongs to, for screen readers. Only documents with tags have this
   * option. Without it, screen readers read the field after everything that is already in
   * `pdf.tags`
   */
  tag?: PdfTag;
}

/** What says something about a field, and not about one of its places (tables 220 to 232) */
const OF_FIELD = [
  ...["Parent", "T", "TU", "TM", "FT", "Ff", "V", "DV", "RV", "DS"],
  ...["Opt", "MaxLen", "TI", "I", "Lock", "SV"],
];

/** Scripts for the value of a field. The others are for the place that somebody clicks (12.6.3) */
export const VALUE_SCRIPTS = new Set(["K", "F", "V", "C"]);

/** What a new place has from the first one, besides its text */
const LOOK = ["F", "BS", "Border", "H", "A"];

/**
 * Show a field in another place as well, such as the name of a customer on each page. All places
 * show the same value, and people can change it in any of them. The new place looks like the first
 * one.
 *
 * @param field Any field except a signature field, which can only be in one place
 */
export function addFieldPlace(
  field: PdfTextField | PdfCheckbox | PdfDropdown | PdfListBox | PdfButton,
  place: NewFieldPlace,
  options?: AddFieldPlaceOptions,
): FieldPlace;
/**
 * Show one of the buttons of a radio group in another place as well. Buttons with the same value
 * are always on and off together. The new button looks like the first one with this value.
 *
 * @param field The radio group
 */
export function addFieldPlace(
  field: PdfRadioGroup,
  place: NewRadioPlace,
  options?: AddFieldPlaceOptions,
): FieldPlace;
export function addFieldPlace(
  field: AnyField,
  place: NewFieldPlace & { value?: string },
  options: AddFieldPlaceOptions = {},
): FieldPlace {
  const { form, node } = field;
  const { context } = form.objects;
  const { page } = place;
  const { x, y, width, height } = toBox(place);

  options = optionsOf(options, context);

  const { tag } = options;

  // Each place would show that it is signed, although nobody has seen the others
  if (field.type === "signature") {
    throw new PdfError("invalid-use", "A signature field can only be in one place");
  }

  if (!form.index.nodes.has(node)) {
    throw new PdfError("invalid-use", `The field "${field.name}" was removed from the document`);
  }

  checkPosition(form, { page, x, y, width, height, tag });

  if (field.type === "radio") {
    needKind(place.value, "text", "value of a radio button");
  }

  const first = field.type === "radio" ? field.buttonFor(place.value!) : node.widgets.at(0);
  const widget = newWidget({ page, x, y, width, height }, {}, undefined);

  copyLook(form, node, first, widget, page, options);

  if (field instanceof ToggleField) {
    const state = first ? field.stateOf(first) : field.state;

    if (first) {
      copyStates(context, first, widget, options);
    }

    // It is on whenever the other one is
    widget.set("AS", state === undefined ? undefined : PdfName.of(state));
  }

  // Before anything is added, because a letter without a font can be a reason to stop
  drawAt(field, widget);

  if (field instanceof ToggleField && first) {
    addState(field, first);
  }

  const ref = context.objects.add(widget);

  addWidget(form, node, widget, ref);
  addTo(page.dict, "Annots", ref);
  form.objects.placed(widget, page);
  context.tags?.addAnnotation(widget, page, tag);

  return placeOf(form.objects, widget, page);
}

/** Write down that there is one more place with the state of another one. */
export function addState(field: ToggleField, from: PdfDict): void {
  const { widgets } = field.node;
  const options = field.entry("Opt");

  // It has a value for each place, in the same order
  if (Array.isArray(options) && options.length === widgets.length) {
    field.dict.set("Opt", [...options, options[widgets.indexOf(from)]]);
  }

  // Without it, only one of them could be on
  if (field.has(Flag.radio)) {
    setFlag(field, Flag.inUnison, true);
  }
}

/** Put another place below a field, which is an object of its own then. */
export function addWidget(form: Form, node: FieldNode, widget: PdfDict, ref: PdfRef): void {
  const dict = separate(form, node);

  widget.set("Parent", form.objects.context.objects.refOf(dict));
  addTo(dict, "Kids", ref);
  form.placed(node, widget);
}

/** Take away from a place what only its field says. */
export function withoutField(widget: PdfDict): void {
  for (const key of OF_FIELD) {
    widget.delete(key);
  }

  widget.set("AA", splitScripts(widget).ofPlace);
}

/** A field with one place is often the same object as the place. Gives the field alone. */
export function separate(form: Form, node: FieldNode): PdfDict {
  const [widget] = node.chain;
  const { objects } = form;
  const { objects: store } = objects.context;

  if (!node.widgets.includes(widget)) {
    return widget;
  }

  const field = new PdfDict();
  const kids = widget.array("Kids") ?? [];

  // What it takes from the field is there twice, because other places can need it too
  for (const key of ["DA", "Q", ...OF_FIELD]) {
    field.set(key, widget.raw(key));
  }

  const { ofField, ofPlace } = splitScripts(widget);
  const ref = store.add(field);

  for (const key of OF_FIELD) {
    widget.delete(key);
  }

  objects.replace(node, ref);
  widget.delete("Kids");
  widget.set("Parent", ref);
  widget.set("AA", ofPlace);
  field.set("AA", ofField);
  field.set("Kids", [...kids, store.refOf(widget) ?? store.add(widget)]);
  form.separated(node, field);

  // In damaged files, others can be below a field that is on a page itself
  for (const kid of kids) {
    toDict(kid)?.set("Parent", ref);
  }

  return field;
}

/** The scripts of a place, and those for the value, which belong to the field. */
function splitScripts(widget: PdfDict): { ofPlace?: PdfDict; ofField?: PdfDict } {
  const [ofPlace, ofField] = [new PdfDict(), new PdfDict()];

  for (const [key, script] of widget.dict("AA")?.entries() ?? []) {
    (VALUE_SCRIPTS.has(key) ? ofField : ofPlace).set(key, script);
  }

  return {
    ofPlace: ofPlace.size > 0 ? ofPlace : undefined,
    ofField: ofField.size > 0 ? ofField : undefined,
  };
}

/** Let a check box or a radio button show the drawings of the first one, if they fit. The others are drawn. */
function copyStates(
  context: DocumentContext,
  first: PdfDict,
  widget: PdfDict,
  { fontSize, color }: AddFieldPlaceOptions,
): void {
  const { width: wide, height: high } = readFrame(first);
  const { width, height } = readFrame(widget);
  const isSameShape = Math.abs(wide * height - high * width) < 0.01 * high * width;
  const hasLook = fontSize !== undefined || color !== undefined;
  const colors = widget.dict("MK");
  const hasColors = colors?.has("BC") === true || colors?.has("BG") === true;
  const states = new PdfDict();

  for (const [state, value] of first.dict("AP")?.dict("N")?.entries() ?? []) {
    const picture = deref(value);

    const fits = isSameShape && !(hasLook && state !== "Off");

    // Many files have the box only in the drawing. It can become wider than it is, but a sign must not
    if (picture instanceof PdfStream && (fits || (state === "Off" && !hasColors))) {
      states.set(state, copyPicture(context, widget, picture));
    }
  }

  widget.set("AP", states.size > 0 ? new PdfDict({ N: states }) : undefined);
}

/** Let a new place look like the first one. */
function copyLook(
  { objects }: Form,
  { chain }: FieldNode,
  first: PdfDict | undefined,
  widget: PdfDict,
  page: PdfPage,
  { fontSize: size, color, align }: AddFieldPlaceOptions,
): void {
  const { context } = objects;
  const look = objects.textStyleOf(first ? [first, ...chain] : chain);
  const scale = scaleOf(page.matrix);
  // The units of its page can be other ones
  const ratio = first ? scale / objects.scaleAt(first) : 1;

  if (first) {
    const colors = first.dict("MK")?.clone() ?? new PdfDict();
    const picture = colors.has("I") ? first.dict("AP")?.stream("N") : undefined;

    // How it is turned is for its own page
    widget.set("MK", colors.set("R", widget.dict("MK")?.raw("R")));

    for (const key of LOOK) {
      widget.set(key, first.raw(key));
    }

    if (ratio !== 1) {
      scaleEdge(widget, ratio);
    }

    widget.set("AA", first === chain[0] ? splitScripts(first).ofPlace : first.raw("AA"));

    const drawn = picture && copyPicture(context, widget, picture);

    if (drawn) {
      widget.set("AP", new PdfDict({ N: drawn }));
    }
  }

  widget.set("Q", quaddingOf(align, context) ?? first?.raw("Q"));
  widget.set(
    "DA",
    writeDefaultAppearance(
      {
        ...look,
        size: size === undefined ? look.size * ratio : fieldSizeOf(size, context, 0) * scale,
        color: color ?? look.color,
      },
      context,
    ),
  );
}
