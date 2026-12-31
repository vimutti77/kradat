import type { PdfDocument } from "../document/document";
import { fontFrom } from "../fonts/font";
import type { FontChoice } from "../graphics/text-layout";
import { listFrom } from "../syntax/options";
import { changeForm } from "./draw-field";
import { formOf } from "./form";

/**
 * Set fonts for letters that the font of a field does not have. Call this before you fill in a
 * form, for example with Thai text if its fields only have Latin letters. Kradat also draws the
 * fields again that it could not draw before without these fonts.
 *
 * @param fonts The fonts, in the order that Kradat tries them
 */
export function setFormFonts(pdf: PdfDocument, fonts: readonly FontChoice[]): void {
  const { context } = pdf;
  const form = formOf(context);

  form.fonts = listFrom(fonts, "fonts of a form", context).flatMap(
    font => fontFrom(font, context, ". Kradat uses the others") ?? [],
  );

  // Only the fields that could not be drawn without them. If the file leaves all to the viewer, that stays until something
  // changes in the form
  if (form.objects.isLeftToViewer && !form.isLeftToViewer) {
    changeForm(form);
  }
}
