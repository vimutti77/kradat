/** Draws form fields. Apps that only read a form do not need this, so no class of a field has it. */

import { canWrite, chooseFonts } from "../annotations/named-fonts";
import type { Font } from "../fonts/font";
import { drawObject } from "../graphics/draw-image";
import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import type { PdfDropdown, PdfListBox } from "./choice-fields";
import { type PdfField, setEntry, textOf } from "./field";
import { fontIn } from "./field-fonts";
import {
  type Drawing,
  type FieldAlign,
  type FieldTextLook,
  fitCells,
  fitLine,
  fitLines,
  fitList,
  USUAL,
} from "./field-text";
import { type AnyField, toField } from "./fields";
import type { Form, PlaceOfField } from "./form";
import { valueIn } from "./form-objects";
import { drawFrame, type Frame, readFrame } from "./frame";
import { fitWithIcon, iconOf } from "./icon-text";
import { drawMark, type MarkLook, markOfCode } from "./marks";
import { formatNumber } from "./number-format";
import { type PdfButton, textFor } from "./push-button";
import type { PdfTextField } from "./text-field";
import type { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";
import { boxAround, drawWidget, markContent, pictureAt, setContent } from "./widget-look";

/** What is in one of the places of a field */
export type Content = (frame: Frame, widget: PdfDict) => Drawing;

/** How a field is to look from now on, of which the file does not know yet. What is not there stays as it is */
export type NewLook = Partial<FieldTextLook>;

const ALIGNS = ["left", "center", "right"] as const satisfies readonly FieldAlign[];

/** Called before anything changes in a form. If the file leaves the look of the fields to viewers, it says it itself then. */
export function changeForm(form: Form): void {
  form.change(places => drawForViewer(form, places));
}

/**
 * Draw fields that come from a document that leaves this to the viewer. If this one said so as well,
 * the viewer would draw all of its other fields again.
 */
export function drawCopied(form: Form, places: readonly PlaceOfField[]): void {
  const { isOutdated } = form;

  // Only these are. The others keep what the file draws, also if they are changed later
  form.isOutdated = true;
  drawAdded(form, places);
  form.isOutdated = isOutdated;
}

/** Draw fields that have something new, and tell if this makes the viewer draw the form. */
export function drawAdded(form: Form, places: readonly PlaceOfField[]): void {
  const { context, isLeftToViewer } = form.objects;
  const [wrong] = drawForViewer(form, places);

  if (wrong && !isLeftToViewer) {
    const { name, error } = wrong;
    const message =
      `The field "${name}" has letters that its font does not have, so viewers draw all fields of the form ` +
      "themselves. To draw them with Kradat, use setFormFonts()";

    context.warn(
      error.code === "missing-glyph"
        ? new PdfError("missing-glyph", message, { text: error.text })
        : error,
      [message],
    );
  }
}

/**
 * Draw fields for the viewer, one place after the other. If some have letters that no font has, the file leaves the form to
 * the viewer. Returns these fields, with what is wrong.
 */
function drawForViewer(
  form: Form,
  places: readonly PlaceOfField[],
): Array<{ name: string; error: PdfError }> {
  const { context } = form.objects;
  const wrong: Array<{ name: string; error: PdfError }> = [];

  form.isRedrawing = true;
  // The viewer may know the letters that the fonts do not have
  context.isStrict = true;

  try {
    for (const [node, widget] of places) {
      try {
        drawAt(toField(form, node), widget);
      } catch (error) {
        if (!(error instanceof PdfError)) {
          throw error;
        }

        wrong.push({ name: node.name, error });
        form.leaveToViewer(widget);
      }
    }
  } finally {
    context.isStrict = false;
    form.isRedrawing = false;
  }

  return wrong;
}

/** All fields are one of these. The class only has what they share. */
const anyFieldOf = (field: PdfField): AnyField => field as AnyField;

/** Draw a field with the value that it has at one place, which the field does not have to know yet. */
export function drawAt(field: PdfField, widget: PdfDict): void {
  const known = anyFieldOf(field);

  switch (known.type) {
    case "text":
    case "dropdown":
    case "list":
      return prepareDrawing(known, contentOf(known), { widgets: [widget] })();
    case "checkbox":
    case "radio":
      changeForm(known.form);
      return show(known, widget, known.state);
    case "button":
      // The others can show more than what the file says about them, such as a picture
      return isWithoutLook(widget) ? prepareText(known, { widgets: [widget] })() : undefined;
    default:
    // The look of a signature is all that there is
  }
}

const isWithoutLook = (widget: PdfDict): boolean => !widget.dict("AP");

// ─── Text ────────────────────────────────────────────────────────────────────

/** Get what sets the value and draws the field. If it cannot be drawn, there is an error before that. */
export const prepareWrite = (
  field: PdfTextField | PdfDropdown | PdfListBox,
  value: PdfValue | undefined,
  content: Content,
): (() => void) =>
  prepareDrawing(field, content, {
    change: () => {
      setEntry(field, "V", value, field.type === "text" ? PdfString.ofText("") : []);
      // The same text with its formatting, which viewers would go on to show
      field.dict.delete("RV");
    },
  });

/** Get what changes something and draws the field. */
export function prepareDrawing(
  field: PdfField,
  content: Content,
  {
    change,
    widgets = field.node.widgets,
  }: { change?: () => void; widgets?: readonly PdfDict[] } = {},
): () => void {
  const { form } = field;
  const drawings = widgets.map(widget => {
    const frame = readFrame(widget);

    return { widget, frame, content: content(frame, widget) };
  });

  return () => {
    changeForm(form);
    change?.();

    for (const { widget, frame, content } of drawings) {
      setContent(form.objects.context, widget, frame, content, !form.isOutdatedAt(widget));
      form.takeFromViewer(widget);
    }
  };
}

/** What a field shows with the value that it has. */
export function contentOf(field: PdfTextField | PdfDropdown | PdfListBox, look?: NewLook): Content {
  switch (field.type) {
    case "text":
      return textContent(field, field.value, look);
    case "dropdown":
      return optionContent(field, field.shown, look);
    default:
      return listContent(field, field.chosenPlaces, look);
  }
}

export function textContent(field: PdfTextField, text: string, look?: NewLook): Content {
  const { context } = field.form.objects;

  return (frame, widget) => {
    const { text: shown, isRed } = field.isPassword
      ? { text: "*".repeat(Array.from(text).length), isRed: false }
      : (formatNumber(text, field.scriptOf(widget)) ?? { text, isRed: false });
    const style = lookFor(field, shown, widget, look);

    if (isRed) {
      style.color = { rgb: [1, 0, 0] };
    }

    return field.comb
      ? fitCells(shown, field.maxLength ?? 1, frame, style, context)
      : field.multiline
        ? fitLines(shown, frame, style, context)
        : fitLine(shown, frame, style, context);
  };
}

export const optionContent =
  (field: PdfDropdown, text: string, look?: NewLook): Content =>
  (frame, widget) =>
    fitLine(text, frame, lookFor(field, text, widget, look), field.form.objects.context);

/** @param chosen The places of the options that are chosen */
export function listContent(field: PdfListBox, chosen: readonly number[], look?: NewLook): Content {
  const places = new Set(chosen);
  const options = field.options.map(({ label }, at) => ({ label, isChosen: places.has(at) }));
  const text = options.map(({ label }) => label).join("");
  const top = field.entry("TI");

  return (frame, widget) =>
    fitList(
      options,
      typeof top === "number" ? Math.max(0, top) : 0,
      frame,
      lookFor(field, text, widget, look),
      field.form.objects.context,
    );
}

/**
 * Whether viewers show the text that a field has with a formatting, or in letters that no font here has. What was
 * read can be written back, and drawing it again would lose that.
 */
export function isOnlyInFile(field: PdfField, text: string): boolean {
  const { widgets } = field.node;

  return (
    widgets.length > 0 &&
    !widgets.some(isWithoutLook) &&
    (field.entry("RV") !== undefined ||
      widgets.some(widget => {
        const own = field.fonts ?? listOf(namedFont(field, widget, text));

        return !canWrite(chooseFonts(text, own, field.form.fonts), text);
      }))
  );
}

const listOf = (font: Font | undefined): readonly Font[] => (font ? [font] : []);

/** The font that the file has for a text in one of the places */
function namedFont(field: PdfField, widget: PdfDict, text: string): Font | undefined {
  const { fonts, objects } = field.form;

  return fontIn(objects, objects.textStyleOf(chainAt(field, widget)).font, widget, text, fonts);
}

/** How to write a text in one of the places. Tells if that is another font than before, which nobody asked for. */
function lookFor(
  field: PdfField,
  text: string,
  widget: PdfDict,
  look: NewLook = {},
): FieldTextLook {
  const { form } = field;
  const { objects } = form;
  const chain = chainAt(field, widget);
  const { size, color } = objects.textStyleOf(chain);
  const align = valueIn(chain, "Q") ?? objects.dict?.number("Q");
  const given = look.fonts ?? field.fonts;
  const named = given ? undefined : namedFont(field, widget, text);
  const fonts = chooseFonts(text, given ?? listOf(named), form.fonts);

  // Files often have only the letters of a font that they use. Others of it would stand out in the middle of a word
  if (named && form.fonts.length === 0 && !fonts.includes(named) && canWrite(fonts, text)) {
    const message =
      `The field "${field.name}" has another font now, because the font ${named.name} in the file does not have all ` +
      "letters of its text. To choose the font, use setFormFonts()";

    objects.context.warn(new PdfError("invalid-use", message), [`font of fields: ${named.name}`]);
  }

  return {
    fonts,
    size: look.size === undefined ? size : look.size * objects.scaleAt(widget),
    color: look.color ?? color,
    align: look.align ?? ALIGNS[typeof align === "number" ? align : 0] ?? "left",
  };
}

/** What a place takes its entries from. */
export const chainAt = ({ dict, node }: PdfField, widget: PdfDict): readonly PdfDict[] =>
  widget === dict ? node.chain : [widget, ...node.chain];

// ─── Buttons ─────────────────────────────────────────────────────────────────

/**
 * Get what writes the text on a button.
 *
 * @param text Another one than before
 * @param isAlone Whether nothing else is on it from now on, such as a picture
 */
export function prepareText(
  button: PdfButton,
  {
    text,
    look,
    widgets = button.node.widgets,
    isAlone = text !== undefined,
  }: {
    text?: string | undefined;
    look?: NewLook;
    widgets?: readonly PdfDict[];
    isAlone?: boolean;
  },
): () => void {
  const { context } = button.form.objects;

  return prepareDrawing(
    button,
    (frame, widget) => {
      const shown = text ?? textFor(widget);
      // Viewers always write it in the middle
      const style: FieldTextLook = { ...lookFor(button, shown, widget, look), align: "center" };
      const icon = isAlone ? undefined : iconOf(widget);

      // As large as possible would be a different size on every button
      return icon
        ? fitWithIcon(icon, shown, frame, widget, style, context)
        : fitLine(shown, frame, style, context, USUAL);
    },
    {
      widgets,
      change: () => {
        for (const widget of isAlone ? widgets : []) {
          const shown = text ?? textFor(widget);

          setOn(widget, { CA: shown ? PdfString.ofText(shown) : undefined });
        }
      },
    },
  );
}

/** Set what is on a button, which is then the same in all of its states. */
export function setOn(
  widget: PdfDict,
  entries: { CA?: PdfValue | undefined; I?: PdfValue | undefined; TP?: number },
): void {
  // Several can have the same one, and only this one changes
  const look = widget.dict("MK")?.clone() ?? new PdfDict();

  for (const key of ["CA", "RC", "AC", "I", "RI", "IX", "TP"]) {
    look.delete(key);
  }

  for (const [key, value] of Object.entries(entries)) {
    look.set(key, value);
  }

  widget.set("MK", look);
}

// ─── Check boxes and radio buttons ───────────────────────────────────────────

/**
 * Switch on the places with a state, and all others off.
 *
 * @param isNew Whether the sign looks different now
 */
export function setState(
  field: PdfCheckbox | PdfRadioGroup,
  state: string | undefined,
  isNew = false,
): void {
  changeForm(field.form);
  field.dict.set("V", PdfName.of(state ?? "Off"));

  for (const widget of field.node.widgets) {
    show(field, widget, state, isNew);
  }
}

function show(
  field: PdfCheckbox | PdfRadioGroup,
  widget: PdfDict,
  state: string | undefined,
  isNew = false,
): void {
  const own = field.stateOf(widget);

  drawStates(field, widget, own, isNew);
  widget.set("AS", PdfName.of(own === state ? own : "Off"));
  field.form.takeFromViewer(widget);
}

/** Draw both states, if the file does not have them. */
function drawStates(
  field: PdfCheckbox | PdfRadioGroup,
  widget: PdfDict,
  state: string,
  isNew: boolean,
): void {
  const { form, isRound } = field;
  const looks = widget.dict("AP")?.dict("N");
  const colors = widget.dict("MK");
  // Files of TCPDF have only the mark there, and leave the box around it to the viewer
  const hasColors = colors?.has("BC") === true || colors?.has("BG") === true;
  const lacksFrame = form.isOutdatedAt(widget) && !looks?.stream("Off") && hasColors;

  if (looks?.stream(state) && !lacksFrame && !isNew) {
    return;
  }

  const frame = readFrame(widget);

  if (frame.width <= 0 || frame.height <= 0) {
    return;
  }

  const { context } = form.objects;
  const { color, size } = form.objects.textStyleOf(chainAt(field, widget));
  const look: MarkLook = {
    style: markOfCode(textOf(colors?.get("CA"))) ?? (isRound ? "circle" : "check"),
    color,
    size,
  };
  const [on, off] = [looks?.stream(state), looks?.stream("Off")];
  // Many files say no colors, and have a box only in their drawings
  const box = off && !hasColors ? pictureAt(context, frame, off) : undefined;
  // Some have it only around the sign. Then the field shows nothing without the sign, and that stays so
  const boxOfSign = on && !off && !hasColors ? boxAround(context, frame, on) : undefined;
  const draw = (isOn: boolean) =>
    drawWidget(context, frame, stamp => {
      if (boxOfSign ?? box) {
        drawObject(stamp, (boxOfSign ?? box)!, { x: 0, y: 0 });
      } else {
        drawFrame(stamp, frame, isRound);
      }

      if (boxOfSign) {
        // The next change looks for the box again
        markContent(stamp, () => drawMark(stamp, frame, look));
      } else if (isOn) {
        drawMark(stamp, frame, look);
      }
    });

  widget.set(
    "AP",
    new PdfDict({
      N: new PdfDict({
        [state]: draw(true),
        Off: off ?? (boxOfSign ? undefined : draw(false)),
      }),
    }),
  );
}
