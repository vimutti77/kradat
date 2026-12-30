import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { savePdf } from "../document/save";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import { extractText } from "../text/extract-text";
import { addSignatureField } from "./add-field";
import { fillForm, getFormValues } from "./fill-form";
import { flattenForm } from "./flatten-form";
import { getSignatureField } from "./get-fields";
import { updateField } from "./update-field";

const load = (): PdfDocument => loadPdf(makePdf({ objects: ONE_PAGE }));

describe("PdfSignatureField", () => {
  it("is added for a later signature", () => {
    const pdf = load();
    const [page] = pdf.pages;

    addSignatureField(
      pdf,
      { name: "ceo", page },
      { x: 10, y: 20, width: 90, height: 30, label: "The CEO" },
    );

    const again = loadPdf(savePdf(pdf));
    const field = getSignatureField(again, "ceo");

    expect(field.label).toBe("The CEO");
    expect(field.places[0].page).toBe(again.pages[0]);
    expect(field.places[0].box).toEqual({ x: 10, y: 20, width: 90, height: 30 });
    expect(field.isSigned).toBe(false);
    expect(field.value).toBeUndefined();
    expect(again.isSigned).toBe(false);
    expect(getFormValues(again)).toEqual({});
  });

  // TypeScript takes it, and nobody could see the field
  it("says that its place is in its options", () => {
    const pdf = load();
    const [page] = pdf.pages;
    const place = { page, x: 10, y: 20, width: 90, height: 30 };

    expect(() => addSignatureField(pdf, { ...place, name: "s" })).toThrow("belongs in its options");
    addSignatureField(pdf, { name: "s", page });
    // Whoever has it in both has it where it belongs
    addSignatureField(pdf, { ...place, name: "both" }, place);
    expect(getSignatureField(pdf, "both").places[0].box).toEqual({
      ...{ x: 10, y: 20, width: 90, height: 30 },
    });
  });

  it("shows a drawing", () => {
    const pdf = load();
    const [page] = pdf.pages;
    const field = addSignatureField(
      pdf,
      { name: "s", page },
      { x: 10, y: 20, width: 90, height: 30 },
    );
    const stamp = createStamp(pdf, { width: 180, height: 60 });

    drawText(stamp, { text: "Signed", x: 20, y: 20 }, { fontSize: 20 });
    updateField(field, { stamp });

    const again = loadPdf(savePdf(pdf));

    flattenForm(again);

    const [line] = extractText(again.pages[0]).lines;

    expect(line.text).toBe("Signed");
    // Half as large as the drawing
    expect(line.box.x).toBeCloseTo(20, 1);
    expect(line.box.height).toBeLessThan(15);

    // Nobody can see this one, whatever it shows
    const hidden = addSignatureField(pdf, { name: "hidden", page: pdf.pages[0] });

    updateField(hidden, { stamp });
    expect(hidden.dict.has("AP")).toBe(false);
  });

  it("cannot be filled", () => {
    const pdf = load();
    const field = addSignatureField(pdf, { name: "s", page: pdf.pages[0] });

    expect(() => fillForm(pdf, { s: "x" })).toThrow('"s" can only be signed');
    expect(field.places[0].box.width).toBe(0);
  });

  it("needs a width and a height, or none of them", () => {
    const pdf = load();
    const [page] = pdf.pages;

    expect(() => addSignatureField(pdf, { name: "s", page }, { x: 0, y: 0, width: 10 })).toThrow(
      "10 × 0",
    );
  });
});
