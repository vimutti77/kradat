/**
 * Draws the pages of a PDF file with PDF.js: when the site is made, for what an example shows from the start, and in the
 * browser after somebody ran it. The viewers of browsers look different, and those of phones often show nothing.
 */

import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";

/** More would take long, and people can download the file */
const MAX_PAGES = 4;
/** Pixels for each one of the page, for sharp screens */
const SCALE = 2;
/** What stays free below the last thing on a page, in points */
const MARGIN = 40;
/** So high can a page be on the site. All of a page fits on the screen then */
const MAX_HEIGHT = 480;

export interface DrawnPage {
  canvas: HTMLCanvasElement;
  /** On the site, where a point is a pixel, or less if the page is high */
  width: number;
  height: number;
}

export interface DrawnPages {
  pages: DrawnPage[];
  /** What people cannot see in the pages, if there is something */
  note?: string;
}

export interface Places {
  /** The folder with the standard fonts, which are not in PDF files */
  fonts: string;
  /** The other half of PDF.js. Without a browser, it finds that itself */
  worker?: string;
}

export async function drawPages(data: Uint8Array, { fonts, worker }: Places): Promise<DrawnPages> {
  if (worker) {
    GlobalWorkerOptions.workerSrc = worker;
  }

  const task = getDocument({
    // PDF.js keeps what it gets
    data: data.slice(),
    standardFontDataUrl: fonts,
    // So that all computers show the same
    useSystemFonts: false,
    verbosity: 0,
  });

  try {
    const pdf = await task.promise;
    const factory = pdf.canvasFactory as CanvasFactory;
    const whole: Drawn[] = [];

    for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number++) {
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: SCALE });
      const drawn = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));

      await page.render({ canvas: drawn.canvas, viewport }).promise;
      whole.push(drawn);
    }

    const end = Math.max(...whole.map(endOf)) + MARGIN * SCALE;

    return {
      pages: whole.map(drawn => cut(drawn, end, factory)),
      note:
        pdf.numPages > MAX_PAGES ? `The first ${MAX_PAGES} of ${pdf.numPages} pages` : undefined,
    };
  } catch (error) {
    if ((error as Error).name === "PasswordException") {
      return { pages: [], note: "The PDF file asks for its password, so its pages are not here" };
    }

    throw error;
  } finally {
    await task.destroy();
  }
}

interface Drawn {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}

/** What PDF.js makes its own canvases with. Its types do not say more than that it is an object. */
interface CanvasFactory {
  create(width: number, height: number): Drawn;
}

/** How many rows of pixels there are until the last one that is not white. */
function endOf({ canvas: { width, height }, context }: Drawn): number {
  const { data } = context.getImageData(0, 0, width, height);
  const pixels = new Uint32Array(data.buffer, data.byteOffset, width * height);

  return Math.floor(pixels.findLastIndex(pixel => pixel !== 0xffffffff) / width) + 1;
}

/** Leaves out the end of a page, where nothing is. */
function cut({ canvas }: Drawn, end: number, factory: CanvasFactory): DrawnPage {
  const { width } = canvas;
  const height = Math.min(end, canvas.height);
  const scale = Math.min(1 / SCALE, MAX_HEIGHT / height);
  const part = factory.create(width, height);

  part.context.drawImage(canvas, 0, 0);

  return {
    canvas: part.canvas,
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}
