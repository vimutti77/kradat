/** Who hears of errors that are no reason to stop, and of warnings. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { drawRectangle } from "../graphics/draw-shapes";
import type { PdfError } from "../syntax/errors";
import { type CreateOptions, createPdf } from "./create";
import { extractPages, mergePdfs } from "./merge";
import { addPage } from "./pages";

const AREA = { x: 0, y: 0, width: 10, height: 10 };

/** Draw a color that is none, and then something that only can look a little different */
function draw(options: CreateOptions): void {
  const page = addPage(createPdf(options));
  const attempt = () => drawRectangle(page, { ...AREA, fill: "#zz" });

  if (process.env.NODE_ENV === "test" && !options.onError) {
    expect(attempt).toThrow("Not a color");
  } else {
    attempt();
  }

  drawRectangle(page, { ...AREA, fill: { linear: ["#f80", { cmyk: [0, 0, 0, 1] }] } });
}

describe("What is no reason to stop", () => {
  const { warn } = console;
  const { NODE_ENV } = process.env;
  let heard: string[] = [];

  const hear =
    (who: string) =>
    ({ message }: Pick<PdfError, "message">): void => {
      heard.push(`${who}: ${message.replace("kradat: ", "").slice(0, 11)}`);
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
      expect(heard).toEqual(["onError: Not a color", "onWarning: A gradient "]);
    }
  });

  it("goes to the console without onWarning", () => {
    draw({ onError });
    expect(heard).toEqual(["onError: Not a color", "console: A gradient "]);
  });

  it("is a warning in production without onError, also for mistakes", () => {
    draw({ onWarning });
    expect(heard).toEqual(["onWarning: A gradient "]);

    heard = [];
    process.env.NODE_ENV = "production";
    draw({ onWarning });
    expect(heard).toEqual(["onWarning: Not a color", "onWarning: A gradient "]);

    heard = [];
    draw({});
    expect(heard).toEqual(["console: Not a color", "console: A gradient "]);
  });

  it("goes to whoever made the document from others", () => {
    const source = createPdf();

    addPage(source);

    for (const pdf of [
      mergePdfs([source], { onError, onWarning }),
      extractPages(source, [0], { onError, onWarning }),
    ]) {
      heard = [];
      drawRectangle(pdf.pages[0], { ...AREA, fill: "#zz" });
      drawRectangle(pdf.pages[0], { ...AREA, fill: { linear: ["#f80", { cmyk: [0, 0, 0, 1] }] } });
      expect(heard).toEqual(["onError: Not a color", "onWarning: A gradient "]);
    }
  });
});
