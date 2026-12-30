import { describe, expect, it } from "bun:test";

import { addTextField } from "../forms/add-field";
import { formOf } from "../forms/form";
import { getFields } from "../forms/get-fields";
import { PdfDict, PdfString } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { FreeNames } from "./free-names";
import { mergePdfs } from "./merge";
import { addPage } from "./pages";

const place = { x: 10, y: 20, width: 100, height: 20 };

function withFields(...names: string[]): PdfDocument {
  const pdf = createPdf();
  const page = addPage(pdf);

  names.forEach(name => addTextField(pdf, { name, page, ...place }));

  return pdf;
}

/** How often a method is called meanwhile. Times would differ from one computer to the next */
function countCalls(prototype: object, name: string, run: () => unknown): number {
  const before = Object.getOwnPropertyDescriptor(prototype, name)!;
  const method = before.value as (...values: unknown[]) => unknown;
  let count = 0;

  Object.defineProperty(prototype, name, {
    ...before,
    value(...values: unknown[]) {
      count++;

      return method.apply(this, values);
    },
  });

  try {
    run();
  } finally {
    Object.defineProperty(prototype, name, before);
  }

  return count;
}

const namesIn = (pdf: PdfDocument) => getFields(pdf).map(({ name }) => name);

describe("names for fields from other documents", () => {
  it("get the first number that is free", () => {
    const names = new FreeNames(formOf(withFields("a", "a (3)", "b.c").context).objects);

    expect(["a", "a", "a", "b", "c", "c"].map(name => names.take(name))).toEqual(
      // Others can have a name that looks like one of these
      ["a (2)", "a (4)", "a (5)", "b (2)", "c", "c (2)"],
    );
    expect(names.take("a (2)")).toBe("a (2) (2)");
  });

  it("are found without trying all numbers again, however many have the same", () => {
    const names = new FreeNames(formOf(createPdf().context).objects);
    const looks = countCalls(Set.prototype, "has", () => {
      for (let i = 1; i < 1000; i++) {
        names.take("a");
      }
    });

    expect(names.take("a")).toBe("a (1000)");
    // To begin with 2 for each were 500,000
    expect(looks).toBeLessThan(2500);
  });
});

describe("merging many forms", () => {
  it("gives all fields a name of their own", () => {
    const merged = mergePdfs([
      withFields("a", "b"),
      withFields("a (2)", "c"),
      withFields("a", "b"),
      withFields("a", "c"),
    ]);

    expect(namesIn(merged)).toEqual(["a", "b", "a (2)", "c", "a (3)", "b (2)", "a (4)", "c (2)"]);
  });

  it("does not read the names of all fields again for each document", () => {
    const readsFor = (documents: number): number => {
      const sources = Array.from({ length: documents }, () => withFields("a", "b", "c", "d"));

      return countCalls(PdfDict.prototype, "text", () => mergePdfs(sources));
    };

    // Twice as many documents were nearly four times the work
    expect(readsFor(40) / readsFor(20)).toBeLessThan(2.1);
  });

  it("sees names that an app changes between two calls", () => {
    const pdf = withFields("a");
    const [{ dict }] = getFields(pdf);

    addPagesFrom(pdf, withFields("a"));
    dict.set("T", PdfString.ofText("b"));
    addPagesFrom(pdf, withFields("a", "b"));

    expect(
      pdf.catalog
        .dict("AcroForm")
        ?.array("Fields")
        ?.map(item => (item as { value: PdfDict }).value.text("T")),
    ).toEqual(["b", "a (2)", "a", "b (2)"]);
  });
});
