/** Makes small PDF files from their source text, so that a test shows exactly what it reads. */

export const bytesOf = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(text, char => char.charCodeAt(0));

export const textOf = (bytes: Uint8Array): string => {
  let text = "";

  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }

  return text;
};

/** A document with one empty page, as objects 1 to 3 */
export const ONE_PAGE: Record<number, string> = {
  1: "<</Type/Catalog/Pages 2 0 R>>",
  2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
  3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>",
};

export interface PdfSource {
  /** The source of each object, by number */
  objects: Record<number, string>;
  /** More entries for the trailer */
  trailer?: string;
  /** What comes before `%PDF-` */
  junk?: string;
}

/** Lines of a cross-reference table for these positions. */
export function xrefLines(positions: Record<number, number>): string {
  return Object.entries(positions)
    .map(([num, pos]) => `${num} 1\n${String(pos).padStart(10, "0")} 00000 n \n`)
    .join("");
}

/** The source of a complete file, with a table. */
export function makePdfText({ objects, trailer = "", junk = "" }: PdfSource): string {
  let text = "%PDF-1.7\n";
  const positions: Record<number, number> = {};

  for (const [num, source] of Object.entries(objects)) {
    positions[Number(num)] = text.length;
    text += `${num} 0 obj\n${source}\nendobj\n`;
  }

  const size = Math.max(...Object.keys(objects).map(Number)) + 1;
  const xref = text.length;

  text += `xref\n0 1\n0000000000 65535 f \n${xrefLines(positions)}`;
  text += `trailer\n<</Root 1 0 R/Size ${size}${trailer}>>\nstartxref\n${xref}\n%%EOF\n`;

  return junk + text;
}

export const makePdf = (source: PdfSource): Uint8Array<ArrayBuffer> => bytesOf(makePdfText(source));

/** Source of a stream object. */
export const streamSource = (data: string, entries = ""): string =>
  `<<${entries}/Length ${data.length}>>\nstream\n${data}\nendstream`;
