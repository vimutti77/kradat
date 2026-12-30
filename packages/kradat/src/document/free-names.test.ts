import { countCalls } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addTextField } from "../forms/add-field";
import { getFields } from "../forms/get-fields";
import { PdfDict, PdfString } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { addAttachment, getAttachments } from "./attachments";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { namesForCopies } from "./free-names";
import { mergePdfs } from "./merge";
import { addPage } from "./pages";

const place = { x: 10, y: 20, width: 100, height: 20 };

function withFields(...names: string[]): PdfDocument {
  const pdf = createPdf();
  const page = addPage(pdf);

  names.forEach(name => addTextField(pdf, { name, page, ...place }));

  return pdf;
}

function withFiles(...names: string[]): PdfDocument {
  const pdf = createPdf();

  addPage(pdf);
  names.forEach(name => addAttachment(pdf, { name, data: Uint8Array.of(1) }));

  return pdf;
}

const namesIn = (pdf: PdfDocument) => getFields(pdf).map(({ name }) => name);

describe("names for fields from other documents", () => {
  it("get the first number that is free", () => {
    const { fields: names } = namesForCopies(withFields("a", "a (3)", "b.c"));

    expect(["a", "a", "a", "b", "c", "c"].map(name => names.take(name))).toEqual(
      // Others can have a name that looks like one of these
      ["a (2)", "a (4)", "a (5)", "b (2)", "c", "c (2)"],
    );
    expect(names.take("a (2)")).toBe("a (2) (2)");
  });

  it("are found without trying all numbers again, however many have the same", () => {
    const { fields: names } = namesForCopies(createPdf());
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

describe("names for files from other documents", () => {
  it("get the first number that is free, in front of what kind of file it is", () => {
    const { files: names } = namesForCopies(withFiles("a.xml", "a (3).xml", "b"));

    expect(["a.xml", "a.xml", "b", "c.xml", "c.xml"].map(name => names.take(name))).toEqual(
      // As `addAttachment()` does it
      ["a (2).xml", "a (4).xml", "b (2)", "c.xml", "c (2).xml"],
    );
  });

  it("are unique in merged documents, also if one is there several times", () => {
    const again = withFiles("a.xml", "a (2).xml");
    const files = getAttachments(mergePdfs([again, withFiles("a.xml"), again]));

    expect(files.map(({ name }) => name).sort()).toEqual(
      ["a (2) (2).xml", "a (2).xml", "a (3).xml", "a (4).xml", "a.xml"].sort(),
    );
    expect(new Set(files.map(({ dict }) => dict)).size).toBe(5);
  });

  // Invoices have a file "factur-x.xml" each. To merge 2000 of them took a second
  it("are found without looking at all files again for each document", () => {
    const readsFor = (documents: number): number => {
      const sources = Array.from({ length: documents }, () => withFiles("a.xml"));

      return countCalls(PdfDict.prototype, "get", () => mergePdfs(sources));
    };

    expect(readsFor(80) / readsFor(40)).toBeLessThan(2.1);
  });

  it("are those that an app has changed between two calls", () => {
    const pdf = withFiles("a.xml");
    const [{ dict }] = getAttachments(pdf);

    addPagesFrom(pdf, withFiles("a.xml"));
    dict.set("UF", PdfString.ofText("b.xml")).set("F", PdfString.ofText("b.xml"));
    addPagesFrom(pdf, withFiles("a.xml", "b.xml"));

    expect(
      getAttachments(pdf)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(["a (2).xml", "a.xml", "b (2).xml", "b.xml"]);
  });
});
