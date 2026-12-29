/** What Kradat knows about standards without `@kradat/standards`, which has their rules. */

import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { PdfDocument } from "./document";

/** A file that says it is PDF/A */
const archive = (): PdfDocument => {
  const pdf = PdfDocument.create();
  const xml =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" ' +
    'xmlns:a="http://www.aiim.org/pdfa/ns/id/" a:part="1" a:conformance="B"/></rdf:RDF>';

  pdf.addPage();
  pdf.catalog.set(
    "Metadata",
    pdf.objects.add(
      new PdfStream(
        new PdfDict({ Type: PdfName.of("Metadata"), Subtype: PdfName.of("XML") }),
        bytesOf(xml),
      ),
    ),
  );

  return PdfDocument.load(pdf.save());
};

describe("standards", () => {
  it("are what the file says, also without a plugin", () => {
    expect(PdfDocument.create().standards).toEqual([]);
    expect(archive().standards).toEqual(["PDF/A-1b"]);
  });

  it("can be removed without a plugin", () => {
    const pdf = archive();

    pdf.standards = [];
    expect(pdf.standards).toEqual([]);
    expect(PdfDocument.load(pdf.save()).standards).toEqual([]);
  });

  it("need a plugin that knows their rules", () => {
    const pdf = archive();

    expect(() => {
      pdf.standards = ["PDF/A-3u"];
    }).toThrow("PDF/A-3u needs @kradat/standards");
    // Nothing of it was done
    expect(pdf.standards).toEqual(["PDF/A-1b"]);
  });

  it("add nothing to documents that follow none", () => {
    const pdf = PdfDocument.create();

    pdf.addPage();
    pdf.standards = [];

    const { catalog } = PdfDocument.load(pdf.save());

    expect(catalog.has("Metadata")).toBe(false);
    expect(catalog.has("OutputIntents")).toBe(false);
  });
});
