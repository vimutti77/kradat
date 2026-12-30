/** The picture that chats and social networks show with a link to a page. Kradat draws it itself. */

import * as k from "kradat";
import { join } from "node:path";

import { drawPages } from "./examples/pages.ts";
import { encode, fonts } from "./examples/results.ts";

/** In points. PDF.js draws two pixels for each, and 1200 × 630 is the size that all of them show whole */
export const size = { width: 600, height: 315 };

const logo = await Bun.file(join(import.meta.dir, "icon.svg")).text();

/** A PNG file, because some of them know nothing newer. */
export async function shareImage({
  title,
  description,
}: {
  title: string;
  description: string;
}): Promise<Uint8Array> {
  const pdf = k.createPdf();
  const page = k.addPage(pdf, { size });
  const width = size.width - 96;
  const top = 104;

  k.drawRectangle(page, { x: 0, y: 0, ...size }, { fill: "#18181b" });
  k.drawRectangle(
    page,
    { x: 0, y: size.height - 6, width: size.width, height: 6 },
    { fill: "#c2410c" },
  );
  k.drawSvg(page, { svg: logo, x: 46, y: 40 }, { width: 32 });
  k.drawText(
    page,
    { text: "Kradat", x: 86, y: 45 },
    { font: "Helvetica-Bold", fontSize: 20, color: "#e4e4e7" },
  );

  const { height: titleHeight } = k.drawText(
    page,
    { text: title, x: 48, y: top },
    { font: "Helvetica-Bold", fontSize: 30, lineHeight: 1.2, color: "#fff", width },
  );

  const start = top + titleHeight + 14;
  const { height } = k.drawText(
    page,
    { text: description, x: 48, y: start },
    { fontSize: 14, lineHeight: 1.45, color: "#a1a1aa", width },
  );

  if (start + height > size.height - 24) {
    throw new Error(`The title and the description are too long for their picture: ${title}`);
  }

  const { pages } = await drawPages(k.savePdf(pdf), { fonts });

  return encode(pages[0].canvas, "image/png");
}
