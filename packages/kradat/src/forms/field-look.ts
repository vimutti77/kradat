import { writeDefaultAppearance } from "../annotations/default-appearance";
import { fontsFrom } from "../fonts/font";
import type { PdfStamp } from "../graphics/stamp";
import { PdfError } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { type ButtonAction, writeAction } from "./button-action";
import { fieldSizeOf, type FieldStyle, type PdfField, quaddingOf } from "./field";
import { drawFrame } from "./frame";
import { PdfButton, showPicture } from "./push-button";
import type { PdfSignatureField } from "./signature-field";
import { setLook } from "./widget-look";

/** Write the text of a field in another way. What you leave out stays as it is. */
export function setFieldStyle(field: PdfField, style: FieldStyle): void {
  const { form, node, dict } = field;
  const { objects } = form;

  style = optionsOf(style, objects.context);

  const { fontSize: size, color } = style;
  const fonts = fontsFrom(style.font, objects.context);
  const align = quaddingOf(style.align, objects.context);
  const look = objects.textStyleOf(node.chain);

  field.checkThere();
  form.change();

  if (fonts.length > 0) {
    field.useFonts(fonts);
    look.font = objects.nameOfFont(fonts[0]);
  }

  const source = writeDefaultAppearance(
    {
      ...look,
      size: fieldSizeOf(size, objects.context, look.size),
      color: color ?? look.color,
    },
    objects.context,
  );

  for (const place of new Set([dict, ...node.widgets])) {
    place.set("DA", source);

    if (align !== undefined) {
      place.set("Q", align || undefined);
    }
  }

  field.restyle();
}

/**
 * Show a drawing on a button instead of its text, or in the field for a signature. It becomes as
 * large as the field is. Do it before the field is signed.
 *
 * @param stamp What `createStamp()` has made
 */
export function setFieldStamp(field: PdfButton | PdfSignatureField, stamp: PdfStamp): void {
  const { form, node } = field;
  const { context } = form.objects;

  field.checkThere();

  if (field instanceof PdfButton) {
    form.change();

    for (const widget of node.widgets) {
      showPicture(widget, setLook(context, widget, stamp, drawFrame));
    }

    return;
  }

  if (field.signature) {
    throw new PdfError("invalid-use", `The field "${field.name}" is signed already`);
  }

  for (const widget of node.widgets) {
    setLook(context, widget, stamp);
  }
}

/**
 * Change what happens when somebody presses a button.
 *
 * @param action Such as `{ type: "SubmitForm", url: "https://…" }`. With undefined, nothing happens.
 *   One that Kradat does not know is reported, and changes nothing
 */
export function setButtonAction(button: PdfButton, action: ButtonAction | undefined): void {
  const { form, node } = button;
  const entry =
    action === undefined
      ? undefined
      : writeAction(action, form.objects.context, ". It does what it did before");

  if (action !== undefined && !entry) {
    return;
  }

  button.checkThere();
  form.change();

  for (const widget of node.widgets) {
    widget.set("A", entry);
  }
}
