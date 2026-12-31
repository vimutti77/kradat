/** The fonts of a form, which its fields only name. */

import {
  canWrite,
  fontFor,
  fontNamed,
  rememberFont,
  USUAL_NAMES,
} from "../annotations/named-fonts";
import type { Font } from "../fonts/font";
import { PdfDict, PdfStream } from "../syntax/values";
import type { FormObjects } from "./form-objects";

/**
 * The font for a text that a name in `/DA` stands for. If it does not have all letters, but one that the field looks like
 * now has them, that is the right one. So it is after a signature, which a font with more letters would break.
 */
export function fontIn(
  { context, dict }: FormObjects,
  name: string | undefined,
  widget: PdfDict,
  text: string,
): Font | undefined {
  const look = widget.dict("AP")?.get("N");
  const drawing = look instanceof PdfStream ? look.dict : undefined;
  // The form should list it. If it does not, what the field looks like now can know it
  const named = fontNamed(name, [dict?.dict("DR"), drawing], context);

  return named && drawing && !canWrite([named], text)
    ? (fontFor(text, drawing, context) ?? named)
    : named;
}

/** The name of a font for `/DA`. The form gets the font if it does not have it. */
export function nameOfFont(objects: FormObjects, font: Font): string {
  const { context } = objects;
  const { ref } = context.fonts.get(font);
  const usual = Object.keys(USUAL_NAMES).find(key => USUAL_NAMES[key] === font.name);

  context.changed(context.fonts);

  if (ref.value instanceof PdfDict) {
    // It cannot be read before it is complete
    rememberFont(ref.value, font);
  }

  return objects.addFont(usual ?? (font.name.replace(/[^\w-]/g, "") || "F"), ref);
}
