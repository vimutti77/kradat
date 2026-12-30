/** Numbers in fields that say how to show them. */

import { makePdf, ONE_PAGE, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { loadPdf } from "../document/load";
import { savePdf } from "../document/save";
import { decodeStream } from "../syntax/filters";
import { PdfStream } from "../syntax/values";
import { fillForm, getFormValues } from "./fill-form";
import { getField, getTextField } from "./get-fields";
import { formatNumber, plainNumber } from "./number-format";
import { updateField } from "./update-field";

const shown = (value: string, script: string) => formatNumber(value, script)?.text;

describe("The format of numbers", () => {
  it("has signs for thousands and decimals", () => {
    const styles = [0, 1, 2, 3, 4].map(style =>
      shown("1234567.891", `AFNumber_Format(2, ${style}, 0, 0, "", true);`),
    );

    expect(styles).toEqual([
      ...["1,234,567.89", "1234567.89", "1.234.567,89", "1234567,89", "1'234'567.89"],
    ]);
    expect(shown("999", 'AFNumber_Format(0,0,0,0,"",false )')).toBe("999");
    expect(shown("0", 'AFNumber_Format(2,2,0,0,"",false)')).toBe("0,00");
  });

  it("has an amount of money and signs for less than zero", () => {
    const amount = (value: string, style: number, isInFront: boolean) =>
      formatNumber(value, `AFNumber_Format(2, 0, ${style}, 0, "\\u20ac", ${isInFront})`);

    expect(amount("5", 3, true)).toEqual({ text: "€5.00", isRed: false });
    expect(amount("-5", 0, true)).toEqual({ text: "-€5.00", isRed: false });
    expect(amount("-5", 1, false)).toEqual({ text: "5.00€", isRed: true });
    expect(amount("-5", 2, true)).toEqual({ text: "(€5.00)", isRed: false });
    expect(amount("-5", 3, false)).toEqual({ text: "(5.00€)", isRed: true });
    // Nothing is left of it
    expect(amount("-0.001", 3, false)).toEqual({ text: "0.00€", isRed: false });
    expect(shown("5", "AFNumber_Format(0, 0, 0, 0, ' \\x42\\'(s), ', false)")).toBe("5 B'(s), ");
  });

  it("can be for percentages", () => {
    expect(shown("0.12345", "AFPercent_Format(2, 0)")).toBe("12.35%");
    expect(shown("-2", "AFPercent_Format(0, 2, true)")).toBe("-%200");
    expect(shown(".5", "AFPercent_Format(1, 2)")).toBe("50,0%");
  });

  it("understands numbers as people and programs write them", () => {
    const points = 'AFNumber_Format(2, 2, 0, 0, "", true)';
    const commas = 'AFNumber_Format(2, 0, 0, 0, "", true)';

    expect(["1.234,5", "1234,5", "1234.5", "1.234.567", "+7"].map(v => shown(v, points))).toEqual([
      ...["1.234,50", "1.234,50", "1.234,50", "1.234.567,00", "7,00"],
    ]);
    expect(["1,234.5", "1,234", "1,23", "1 234", "1'234"].map(v => shown(v, commas))).toEqual([
      ...["1,234.50", "1,234.00", "1.23", "1,234.00", "1,234.00"],
    ]);
  });

  it("does not lose digits as numbers of JavaScript do", () => {
    const script = 'AFNumber_Format(2, 0, 0, 0, "", true)';

    expect(shown("12345678901234567890.125", script)).toBe("12,345,678,901,234,567,890.13");
    expect(shown("1.005", script)).toBe("1.01");
    expect(shown("9.999", script)).toBe("10.00");
  });

  it("is only for numbers, and only for scripts that are known", () => {
    const script = 'AFNumber_Format(2, 0, 0, 0, "", true)';

    for (const text of ["", "-", "1.2A", "12 baht", ".", "1".repeat(101)]) {
      expect(shown(text, script)).toBeUndefined();
    }

    for (const other of [
      "",
      "foo(1)",
      'AFDate_FormatEx("dd-mmm-yy")',
      `${script}; event.value = "x"; foo(${"1".repeat(2000)})`,
      `if (a) { ${script} }`,
    ]) {
      expect(shown("5", other)).toBeUndefined();
    }

    // Damaged, but it says enough
    expect(shown("5", "AFNumber_Format()")).toBe("5");
    expect(shown("5", "AFNumber_Format(-1, 9, x)")).toBe("5");
  });

  it("does not take long to see that a long text is no number", () => {
    // It took 9 seconds, and four times as long for a text twice as long
    const start = performance.now();

    expect(formatNumber(`9${"0".repeat(80_000)}x`, "AFNumber_Format(2)")).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("is stored as the scripts of viewers read it", () => {
    const commas = 'AFNumber_Format(2, 0, 0, 0, "", true)';
    const points = 'AFNumber_Format(2, 2, 0, 0, "", true)';
    const plain = (script: string, ...values: string[]) =>
      values.map(value => plainNumber(value, script));

    expect(plain(commas, "1,234.50", "1 234", "+5", "-1'234,5")).toEqual([
      "1234.50",
      "1234",
      "5",
      "-1234.5",
    ]);
    expect(plain(points, "1.234,50", "1.234.567", "1.234")).toEqual([
      "1234.50",
      "1234567",
      "1.234",
    ]);
    expect(plain("AFPercent_Format(1, 2)", "0,125")).toEqual(["0.125"]);
    expect(plain(commas, "about 5", "5 THB", "")).toEqual([undefined, undefined, undefined]);
    expect(plain('AFDate_FormatEx("d/m/yy")', "1,234")).toEqual([undefined]);

    // What is stored is read again, and has to stay the same number, also in a field with little room
    for (const script of [commas, points]) {
      for (const value of ["1,234.50", "1.234,50", "1.234", ",5", "007", "5.", "-.5", "12,345"]) {
        const stored = plainNumber(value, script) ?? "";

        expect(plainNumber(stored, script)).toBe(stored);
        expect(shown(stored, script)).toBe(shown(value, script));
        expect(stored.length).toBeLessThan(value.length + 1);
        expect(Number.isNaN(Number(stored))).toBe(false);
      }
    }
  });

  it("is what a field shows, and not its value", () => {
    const widget = "/Type/Annot/Subtype/Widget/Rect[0 0 100 20]";
    const script = "/AA<</F<</S/JavaScript/JS(AFNumber_Format\\(2,0,1,0,'',true\\))>>>>";
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R 5 0 R]/DA(/Helv 9 Tf 0 g)>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R 6 0 R]>>",
          4: `<</T(a)/FT/Tx${widget}${script}>>`,
          5: `<</T(b)/FT/Tx/Ff 8192/Kids[6 0 R]${script}>>`,
          6: `<</Parent 5 0 R${widget}>>`,
        },
      }),
    );
    const contentOf = (name: string) => {
      const look = getField(pdf, name)?.places[0].dict.dict("AP")?.get("N");

      return look instanceof PdfStream ? textOf(decodeStream(look).data) : "";
    };

    fillForm(pdf, { a: "-1234.5", b: "1234" });
    savePdf(pdf);

    expect(getFormValues(pdf)).toEqual({ a: "-1234.5", b: "1234" });

    // Viewers read this as 1.234, show it as 1.23, and add that up
    fillForm(pdf, { a: "-1,234.50", b: "1,23" });
    savePdf(pdf);
    // Nobody sees what a password is, so that it stays as it was given
    expect(getFormValues(pdf)).toEqual({ a: "-1234.50", b: "1,23" });
    expect(contentOf("a")).toContain("(1,234.50) Tj");
    expect(contentOf("a")).toContain("1 0 0 rg");
    // It is a password
    expect(contentOf("b")).toContain("(****) Tj");

    updateField(getTextField(pdf, "a"), { value: "none" });
    savePdf(pdf);
    expect(contentOf("a")).toContain("(none) Tj");
    expect(contentOf("a")).toContain("0 g");
  });
});
