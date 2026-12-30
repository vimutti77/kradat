/** Draws form fields. Apps that only read a form do not need this, so no class of a field has it. */

import { canWrite, chooseFonts } from "../annotations/named-fonts";
import type { Font } from "../fonts/font";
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
import type { Form } from "./form";
import { type FieldNode, valueIn } from "./form-objects";
import { type Frame, readFrame } from "./frame";
import { drawButton, type MarkLook, markOfCode } from "./marks";
import { formatNumber } from "./number-format";
import { type PdfButton, textFor } from "./push-button";
import type { PdfTextField } from "./text-field";
import type { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";
import { drawWidget, setContent } from "./widget-look";

/** What is in one of the places of a field */
export type Content = (frame: Frame, widget: PdfDict) => Drawing;

/** How a field is to look from now on, of which the file does not know yet. What is not there stays as it is */
export type NewLook = Partial<FieldTextLook>;

const ALIGNS = ["left", "center", "right"] as const satisfies readonly FieldAlign[];

/** Called before anything changes in a form. If the file leaves the look of the fields to viewers, it says it itself then. */
export function changeForm(form: Form): void {
  form.change(() => {
    form.isOutdated = true;
    form.objects.isLeftToViewer = false;
    drawForViewer(form, () => redrawAll(form, form.nodes));
  });
}

/**
 * Draw fields that come from a document that leaves this to the viewer. If this one said so as well,
 * the viewer would draw all of its other fields again.
 */
export function drawCopied(form: Form, draw: () => void): void {
  const { isOutdated } = form;

  // Only these are. The others keep what the file draws, also if they are changed later
  form.isOutdated = true;
  drawForViewer(form, draw);
  form.isOutdated = isOutdated;
}

export function redrawAll(form: Form, nodes: readonly FieldNode[]): void {
  for (const node of nodes) {
    redraw(toField(form, node));
  }
}

/** Draw fields for the viewer, or leave all to it if there are letters that no font has. */
export function drawForViewer(form: Form, draw: () => void): void {
  const { objects } = form;
  const { context } = objects;

  form.isRedrawing = true;
  // The viewer may know the letters that the fonts do not have
  context.isStrict = true;

  try {
    draw();
  } catch (error) {
    if (!(error instanceof PdfError)) {
      throw error;
    }

    objects.isLeftToViewer = true;
  } finally {
    context.isStrict = false;
    form.isRedrawing = false;
  }
}

/** All fields are one of these. The class only has what they share. */
const anyFieldOf = (field: PdfField): AnyField => field as AnyField;

/** Draw a field with the value that it has. */
export function redraw(field: PdfField): void {
  const known = anyFieldOf(field);

  switch (known.type) {
    case "text":
    case "dropdown":
    case "list":
      return prepareWrite(known, known.entry("V"), contentOf(known))();
    case "checkbox":
    case "radio":
      return setState(known, known.state);
    case "button":
      // The others can show more than what the file says about them
      return prepareText(known, { widgets: known.node.widgets.filter(isWithoutLook) })();
    default:
    // The look of a signature is all that there is
  }
}

/** The same at one place only, which the field does not have to know yet. */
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
      // It has a picture otherwise
      return isWithoutLook(widget) ? prepareText(known, { widgets: [widget] })() : undefined;
    default:
    // A signature has no other places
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
      setContent(form.objects.context, widget, frame, content, !form.isOutdated);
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
      widgets.some(widget => !canWrite(lookFor(field, text, widget).fonts, text)))
  );
}

/** How to write a text in one of the places. */
function lookFor(
  field: PdfField,
  text: string,
  widget: PdfDict,
  look: NewLook = {},
): FieldTextLook {
  const { objects, fonts } = field.form;
  const chain = chainAt(field, widget);
  const { font, size, color } = objects.textStyleOf(chain);
  const align = valueIn(chain, "Q") ?? objects.dict?.number("Q");
  const named = (): Font[] => [fontIn(objects, font, widget)].filter(item => item !== undefined);

  return {
    fonts: chooseFonts(text, look.fonts ?? field.fonts ?? named(), fonts),
    size: look.size ?? size,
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

      // Viewers always write it in the middle. As large as possible would be a different size on every button
      return fitLine(
        shown,
        frame,
        { ...lookFor(button, shown, widget, look), align: "center" },
        context,
        USUAL,
      );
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
  const lacksFrame =
    form.isOutdated &&
    !looks?.stream("Off") &&
    (colors?.has("BC") === true || colors?.has("BG") === true);

  if (looks?.stream(state) && !lacksFrame && !isNew) {
    return;
  }

  const frame = readFrame(widget);

  if (frame.width <= 0 || frame.height <= 0) {
    return;
  }

  const { color, size } = form.objects.textStyleOf(chainAt(field, widget));
  const look: MarkLook = {
    style: markOfCode(textOf(colors?.get("CA"))) ?? (isRound ? "circle" : "check"),
    color,
    size,
    isRound,
  };
  const draw = (isOn: boolean) =>
    drawWidget(form.objects.context, frame, stamp => {
      drawButton(stamp, frame, look, isOn);
    });

  widget.set(
    "AP",
    new PdfDict({
      N: new PdfDict({ [state]: draw(true), Off: looks?.stream("Off") ?? draw(false) }),
    }),
  );
}
