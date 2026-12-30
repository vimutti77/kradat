/** Reads how somebody wants an area to look who has marked it to be taken out (ISO 32000-1, 12.5.6.23). */

import type { PdfAnnotation } from "../annotations/annotation";
import { readDefaultAppearance } from "../annotations/default-appearance";
import { chooseFonts, fontNamed } from "../annotations/named-fonts";
import { colorFrom } from "../graphics/color";
import { PdfError } from "../syntax/errors";
import type { RedactOptions } from "./redact";

/** The options for the area of a mark. What the caller wants counts more than what the mark has. */
export function optionsForMark(
  { dict, page: { context } }: PdfAnnotation,
  options: RedactOptions,
): RedactOptions {
  const tell = (message: string, outcome: string): void =>
    context.warn(new PdfError("unsupported", message), [message], outcome);
  const drawing = dict.stream("RO");
  const source = dict.string("DA");
  const look = readDefaultAppearance(source);
  // Without a color, viewers cover nothing. If there is a drawing instead of it, they do
  const fill = colorFrom(dict.numbers("IC")) ?? (drawing ? undefined : false);
  const own = dict.text("OverlayText")?.replace(/\r\n?/g, "\n");
  const text = options.text === undefined ? own : options.text;

  if (drawing && options.fill === undefined && options.text === undefined) {
    tell(
      "A mark has its own drawing for the area, which redact() does not use",
      ". Kradat uses the color and the text of the mark, or black if there is no color",
    );
  }

  if (own && text === own && dict.get("Repeat") === true) {
    tell("The text of a mark should repeat until it fills the area", ". Kradat writes it once");
  }

  const form = context.objects.trailer.dict("Root")?.dict("AcroForm");
  const font = fontNamed(look.font, [form?.dict("DR")], context);
  const usual: RedactOptions = {
    fill,
    text,
    font: chooseFonts(text || "", font ? [font] : [], []),
    fontSize: look.size || "auto",
    // It is meant for the color of the mark. On another one, maybe nobody can read it
    color: source && options.fill === undefined ? look.color : undefined,
    align: (["left", "center", "right"] as const)[dict.number("Q") ?? 0],
  };
  const given = Object.entries(options).filter(([, value]) => value !== undefined);

  return { ...usual, ...Object.fromEntries(given) };
}
