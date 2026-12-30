/** Who hears of errors that are no reason to stop, and of warnings. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addTextField } from "../forms/add-field";
import { drawRectangle } from "../graphics/draw-shapes";
import type { PdfError } from "../syntax/errors";
import { PdfString } from "../syntax/values";
import { createPdf, type CreatePdfOptions } from "./create";
import { extractPages, mergePdfs } from "./merge";
import { addPage } from "./pages";
import { savePdf } from "./save";

const AREA = { x: 0, y: 0, width: 10, height: 10 };

/** Draw a color that is none, and then something that only can look a little different */
function draw(options: CreatePdfOptions): void {
  const page = addPage(createPdf(options));
  const attempt = () => drawRectangle(page, AREA, { fill: "#zz" });

  if (process.env.NODE_ENV === "test" && !options.onError) {
    expect(attempt).toThrow("This is not a color");
  } else {
    attempt();
  }

  drawRectangle(page, AREA, { fill: { linear: ["#f80", { cmyk: [0, 0, 0, 1] }] } });
}

describe("What is no reason to stop", () => {
  const { warn } = console;
  const { NODE_ENV } = process.env;
  let heard: string[] = [];

  const hear =
    (who: string) =>
    ({ message }: Pick<PdfError, "message">): void => {
      heard.push(`${who}: ${message.replace("kradat: ", "").slice(0, 19)}`);
    };
  const [onError, onWarning] = [hear("onError"), hear("onWarning")];

  beforeEach(() => {
    heard = [];
    console.warn = (message: string) => hear("console")({ message });
  });

  afterEach(() => {
    console.warn = warn;
    process.env.NODE_ENV = NODE_ENV;
  });

  it("goes to onError if it is a mistake, and to onWarning if it is none", () => {
    // Both went to `onError`, so that throwing there also stopped at what is no mistake
    for (const mode of ["test", "production"]) {
      process.env.NODE_ENV = mode;
      heard = [];

      draw({ onError, onWarning });
      expect(heard).toEqual(["onError: This is not a color", "onWarning: A gradient has both"]);
    }
  });

  it("goes to the console without onWarning", () => {
    draw({ onError });
    expect(heard).toEqual(["onError: This is not a color", "console: A gradient has both"]);
  });

  it("is a warning in production without onError, also for mistakes", () => {
    draw({ onWarning });
    expect(heard).toEqual(["onWarning: A gradient has both"]);

    heard = [];
    process.env.NODE_ENV = "production";
    draw({ onWarning });
    expect(heard).toEqual(["onWarning: This is not a color", "onWarning: A gradient has both"]);

    heard = [];
    draw({});
    expect(heard).toEqual(["console: This is not a color", "console: A gradient has both"]);
  });

  // Nobody heard of it anymore. In production, it was only in the console
  it("goes to whoever hears of the document that the pages come from", () => {
    const source = createPdf({ onError, onWarning, plugins: [], linkStyle: false, autoTag: false });

    addPage(source);
    drawRectangle(extractPages(source, [0]).pages[0], AREA, { fill: "#zz" });
    // It can also be somebody else
    drawRectangle(extractPages(source, [0], { onError: hear("own") }).pages[0], AREA, {
      fill: "#zz",
    });
    extractPages(source, [0], { keepTags: null as unknown as boolean, onError: hear("own") });
    expect(heard).toEqual([
      "onError: This is not a color",
      "own: This is not a color",
      'own: "keepTags" cannot b',
    ]);
  });

  it("goes to whoever merges files", () => {
    const pdf = createPdf();

    addTextField(pdf, { name: "a", page: addPage(pdf), ...AREA }).dict.set(
      "V",
      PdfString.ofText("ไทย"),
    );
    pdf.catalog.dict("AcroForm")!.set("NeedAppearances", true);

    // The file is written by a program that leaves the drawing to viewers
    mergePdfs([savePdf(pdf)], { onError, onWarning });
    expect(heard).toEqual([]);
  });

  it("goes to whoever made the document from others", () => {
    const source = createPdf();

    addPage(source);

    for (const pdf of [
      mergePdfs([source], { onError, onWarning }),
      extractPages(source, [0], { onError, onWarning }),
    ]) {
      heard = [];
      drawRectangle(pdf.pages[0], AREA, { fill: "#zz" });
      drawRectangle(pdf.pages[0], AREA, { fill: { linear: ["#f80", { cmyk: [0, 0, 0, 1] }] } });
      expect(heard).toEqual(["onError: This is not a color", "onWarning: A gradient has both"]);
    }
  });
});
