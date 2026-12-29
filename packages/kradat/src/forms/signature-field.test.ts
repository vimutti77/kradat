import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { savePdf } from "../document/save";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import { readText } from "../text/read-text";

const load = (): PdfDocument => loadPdf(makePdf({ objects: ONE_PAGE }));

describe("PdfSignatureField", () => {
  it("is added for a later signature", () => {
    const pdf = load();
    const [page] = pdf.pages;

    pdf.form.addSignatureField("ceo", {
      page,
      x: 10,
      y: 20,
      width: 90,
      height: 30,
      label: "The CEO",
    });

    const again = loadPdf(savePdf(pdf));
    const field = again.form.signatureField("ceo");

    expect(field.label).toBe("The CEO");
    expect(field.places[0].page).toBe(again.pages[0]);
    expect(field.places[0].box).toEqual({ x: 10, y: 20, width: 90, height: 30 });
    expect(field.signature).toBeUndefined();
    expect(field.value).toBeUndefined();
    expect(again.isSigned).toBe(false);
    expect(again.form.values).toEqual({});
  });

  it("shows a drawing", () => {
    const pdf = load();
    const [page] = pdf.pages;
    const field = pdf.form.addSignatureField("s", { page, x: 10, y: 20, width: 90, height: 30 });
    const stamp = createStamp(pdf, { width: 180, height: 60 });

    drawText(stamp, "Signed", { x: 20, y: 20, size: 20 });
    field.setLook(stamp);

    const again = loadPdf(savePdf(pdf));

    again.form.flatten();

    const [line] = readText(again.pages[0]).lines;

    expect(line.text).toBe("Signed");
    // Half as large as the drawing
    expect(line.box.x).toBeCloseTo(20, 1);
    expect(line.box.height).toBeLessThan(15);

    // Nobody can see this one, whatever it shows
    const hidden = pdf.form.addSignatureField("hidden", { page: pdf.pages[0] });

    hidden.setLook(stamp);
    expect(hidden.dict.has("AP")).toBe(false);
  });

  it("cannot be filled", () => {
    const pdf = load();
    const field = pdf.form.addSignatureField("s", { page: pdf.pages[0] });

    expect(() => pdf.form.fill({ s: "x" })).toThrow('"s" can only be signed');
    expect(field.places[0].box.width).toBe(0);
  });

  it("needs a width and a height, or none of them", () => {
    const pdf = load();
    const [page] = pdf.pages;

    expect(() => pdf.form.addSignatureField("s", { page, x: 0, y: 0, width: 10 })).toThrow(
      "10 × 0",
    );
  });
});
