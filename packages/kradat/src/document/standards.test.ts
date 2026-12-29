/** What Kradat knows about standards without `@kradat/standards`, which has their rules. */

import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { type LoadOptions, PdfDocument } from "./document";

/** A file that says it is PDF/A */
const archive = (options: LoadOptions = {}): PdfDocument => {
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

  return PdfDocument.load(pdf.save(), options);
};

describe("standards", () => {
  it("are what the file says", () => {
    expect(PdfDocument.create().standards).toEqual([]);
    expect(archive().standards).toEqual(["PDF/A-1b"]);
  });

  it("are those that the rules have nothing against", () => {
    const strict = archive();
    const pdf = archive({ onError: () => undefined });
    const seen: string[] = [];
    const claimFor = (document: PdfDocument): string[] =>
      document.claimStandards(["PDF/A-3u", "PDF/UA-1", "PDF/UA-1"], (_, standard) => {
        seen.push(standard);

        return standard === "PDF/UA-1" ? ["Page 1: it is wrong"] : [];
      });

    expect(() => claimFor(strict)).toThrow(
      "The document cannot be PDF/UA-1:\n- Page 1: it is wrong",
    );
    // Nothing of it was done
    expect(strict.standards).toEqual(["PDF/A-1b"]);
    seen.length = 0;
    expect(claimFor(pdf)).toEqual(["PDF/A-3u"]);
    expect(PdfDocument.load(pdf.save()).standards).toEqual(["PDF/A-3u"]);
    // When it is saved, only those count that the file says
    expect(seen).toEqual(["PDF/A-3u", "PDF/UA-1", "PDF/A-3u"]);
  });

  it("add nothing to documents that follow none", () => {
    const pdf = PdfDocument.create();

    pdf.addPage();
    pdf.claimStandards([], () => []);

    const { catalog } = PdfDocument.load(pdf.save());

    expect(catalog.has("Metadata")).toBe(false);
    expect(catalog.has("OutputIntents")).toBe(false);
  });
});
