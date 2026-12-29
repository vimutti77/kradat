/**
 * Documents with thousands of things of a kind. These tests take a fraction of a second. If each
 * change went through all the others again, they would run into the time limit.
 */

import { makePdf, ONE_PAGE, streamSource } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { PdfLink } from "../annotations/annotation";
import type { TextContent, TextLayout } from "../graphics/text-layout";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import { PdfDocument } from "./document";

const COLORS = ["#000", "#c00"] as const;

const FONT = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";

const place = { x: 10, y: 10, width: 50, height: 12 };

const numbers = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

function withPages(count: number): PdfDocument {
  const pdf = PdfDocument.create();

  for (let i = 0; i < count; i++) {
    pdf.addPage();
  }

  return pdf;
}

describe("many", () => {
  it("pages", () => {
    const pdf = withPages(100_000);

    expect(pdf.pages).toHaveLength(100_000);
    expect(pdf.catalog.dict("Pages")?.number("Count")).toBe(100_000);
  });

  it("pages with numbers of their own", () => {
    const pdf = withPages(5000);

    pdf.pageLabels = numbers(5000).map(from => ({ from, prefix: `${from}-` }));

    for (let i = 0; i < 3000; i++) {
      pdf.addPage();
    }

    expect(pdf.pages[7999].label).toBe("4999-3001");
    expect(pdf.pages.map(page => page.label)).toHaveLength(8000);
  });

  it("pages that were numbered before they were added", () => {
    const pdf = PdfDocument.create();

    pdf.pageLabels = numbers(20_000).map(from => ({ from, prefix: `${from}-` }));

    for (let i = 0; i < 20_000; i++) {
      pdf.addPage();
    }

    expect(pdf.pages[19_999].label).toBe("19999-1");
  });

  it("marks in each other", () => {
    const count = 60_000;
    const pdf = PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 999999 100]/Contents 4 0 R/Resources<</Font<</F ${FONT}>>>>>>`,
          4: streamSource(`BT /F 10 Tf ${"/P BMC ".repeat(count)}${"(a) Tj ".repeat(count)}ET`),
        },
      }),
    );

    expect(pdf.pages[0].readText().text).toHaveLength(count);
  });

  it("files that have an attachment with the same name", () => {
    const invoice = withPages(1);

    invoice.attachments.add("invoice.xml", new Uint8Array(10));

    const file = invoice.save();
    const pdf = PdfDocument.merge(numbers(300).map(() => file));
    const { attachments } = PdfDocument.load(pdf.save());

    expect(attachments.size).toBe(300);
    expect(attachments.has("invoice (300).xml")).toBe(true);
  });

  it("form fields", () => {
    const pdf = withPages(40);
    const names = numbers(3000).map(i => `row${i % 1000}.${i}`);

    for (const [i, name] of names.entries()) {
      pdf.form.addTextField(name, { page: pdf.pages[i % 40], ...place });
    }

    expect(pdf.form.size).toBe(3000);

    for (const name of names.slice(0, 1500)) {
      pdf.form.get(name)?.remove();
    }

    pdf.removePage(0);
    expect(pdf.form.size).toBe(1500 - 37);
    pdf.flatten();
    expect(pdf.form.size).toBe(0);
  });

  it("comments on a page", () => {
    const pdf = withPages(1);
    const { annotations, dict } = pdf.pages[0];

    dict.set(
      "Annots",
      numbers(30_000).map(i =>
        pdf.objects.add(
          new PdfDict({
            Subtype: PdfName.of("Highlight"),
            Rect: [0, i, 9, i + 9],
            QuadPoints: [0, i + 9, 9, i + 9, 0, i, 9, i],
          }),
        ),
      ),
    );
    expect(annotations.size).toBe(30_000);
    expect(annotations.flatten()).toEqual([]);
    expect(annotations.size).toBe(0);
  });

  it("transparent groups on a page", () => {
    const pdf = withPages(1);
    const [page] = pdf.pages;

    for (const x of numbers(30_000)) {
      page.drawGroup({ opacity: 0.5 }, group => {
        group.drawRectangle({ x, y: 0, width: 1, height: 1 });
        group.drawRectangle({ x, y: 1, width: 1, height: 1 });
      });
    }

    expect(page.dict.dict("Resources")?.dict("XObject")?.size).toBe(30_000);
  });

  it("pages of a long text", () => {
    const pdf = PdfDocument.create();
    const paragraph = "Some words that go on, and on. ".repeat(40);
    const text = Array.from({ length: 400 }, (_, i) => `${i} ${paragraph}`).join("\n");
    const options = { width: 500, size: 10 };
    const lines: string[] = [];
    let { rest, lines: first } = pdf.layoutText(text, { ...options, height: 700 });

    lines.push(...first.map(line => line.text));

    while (rest) {
      ({ rest, lines: first } = pdf.layoutText(rest, { ...options, height: 700 }));
      lines.push(...first.map(line => line.text));
    }

    expect(lines).toEqual(pdf.layoutText(text, options).lines.map(line => line.text));
  });

  // Such as a program whose words have colors
  it("parts of a text that look different", () => {
    const pdf = PdfDocument.create();
    const parts = numbers(50_000).map(i => ({ text: "word ", color: COLORS[i % 2] }));
    let rest: TextContent | undefined = parts;
    let count = 0;

    while (rest) {
      const layout: TextLayout = pdf.layoutText(rest, { width: 500, height: 700 });

      count += layout.lines.map(line => line.text).join("").length;
      ({ rest } = layout);
    }

    expect(count).toBe(50_000 * 5);
  });

  it("links to places with a name", () => {
    const pdf = withPages(10);
    const name = (i: number) => PdfString.ofText(`section.${10_000 + i}`);

    pdf.catalog.set(
      "Names",
      new PdfDict({
        Dests: new PdfDict({
          Names: numbers(5000).flatMap(i => [name(i), [pdf.pages[i % 10].ref, PdfName.of("Fit")]]),
        }),
      }),
    );

    const [page] = pdf.pages;

    for (const i of numbers(5000)) {
      page.annotations.addLink(place, { page }).dict.set("Dest", name(i));
    }

    const again = PdfDocument.load(pdf.save());
    const links = [...again.pages[0].annotations] as PdfLink[];

    expect(links).toHaveLength(5000);
    expect(links.every((link, i) => link.destination?.page === again.pages[i % 10])).toBe(true);
  });
});
