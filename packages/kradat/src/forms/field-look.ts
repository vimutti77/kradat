import { writeDefaultAppearance } from "../annotations/default-appearance";
import type { PdfStamp } from "../graphics/stamp";
import { PdfError } from "../syntax/errors";
import { type ButtonAction, writeAction } from "./button-action";
import { ALIGNS, fieldSizeOf, type FieldStyle, fontsOf, type PdfField } from "./field";
import { drawFrame } from "./frame";
import { PdfPushButton, showPicture } from "./push-button";
import type { PdfSignatureField } from "./signature-field";
import { setLook } from "./widget-look";

/** Write the text of a field in another way. What you leave out stays as it is. */
export function setFieldStyle(field: PdfField, style: FieldStyle): void {
  const { form, node, dict } = field;
  const { objects } = form;
  const { size, color, align } = style;
  const fonts = fontsOf(style);
  const look = objects.textStyleOf(node.chain);

  form.change();

  if (fonts.length > 0) {
    field.useFonts(fonts);
    look.font = objects.nameOfFont(fonts[0]);
  }

  const source = writeDefaultAppearance(
    {
      ...look,
      size: fieldSizeOf(size ?? look.size, objects.context),
      color: color ?? look.color,
    },
    objects.context,
  );

  for (const place of new Set([dict, ...node.widgets])) {
    place.set("DA", source);

    if (align) {
      place.set("Q", ALIGNS.indexOf(align) || undefined);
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
export function setFieldLook(field: PdfPushButton | PdfSignatureField, stamp: PdfStamp): void {
  const { form, node } = field;
  const { context } = form.objects;

  if (field instanceof PdfPushButton) {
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
 * @param action Such as `{ type: "SubmitForm", url: "https://…" }`. With undefined, nothing happens
 */
export function setButtonAction(button: PdfPushButton, action: ButtonAction | undefined): void {
  const { form, node } = button;
  const entry = action && writeAction(action, form.objects.context);

  form.change();

  for (const widget of node.widgets) {
    widget.set("A", entry);
  }
}
