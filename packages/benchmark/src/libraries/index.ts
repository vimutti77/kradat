import type { Case } from "../measure";
import type { Files, Library } from "./tasks";

/** Loaded one at a time, so that none of them changes how fast another one is */
export const LIBRARIES: Record<string, () => Promise<Library>> = {
  Kradat: async () => (await import("./kradat")).kradat,
  LibPDF: async () => (await import("./libpdf")).libpdf,
  "pdf-lib": async () => (await import("./pdf-lib")).pdfLib,
  "@cantoo/pdf-lib": async () => (await import("./cantoo")).cantoo,
  PDFKit: async () => (await import("./pdfkit")).pdfkit,
  jsPDF: async () => (await import("./jspdf")).jspdf,
  "PDF.js": async () => (await import("./pdfjs")).pdfjs,
};

export const casesOf = (library: Library, files: Files): Case[] =>
  Object.entries(library.tasks(files)).map(([name, run]) => ({ name, run }));

/** @param read Gives the bytes of a file that `makeSharedFiles` has made */
export async function openFiles(read: (name: string) => Promise<ArrayBuffer>): Promise<Files> {
  const open = async (name: string) => {
    const bytes = new Uint8Array(await read(name));

    return () => bytes.slice();
  };
  const chapters = await Promise.all(
    Array.from({ length: 10 }, (_, i) => open(`chapter-${i}.pdf`)),
  );

  return {
    font: await open("liberation.ttf"),
    letters: await open("letters.ttf"),
    picture: await open("photo.png"),
    report: await open("report.pdf"),
    article: await open("article.pdf"),
    secret: await open("secret.pdf"),
    form: await open("form.pdf"),
    chapters: () => chapters.map(chapter => chapter()),
  };
}
