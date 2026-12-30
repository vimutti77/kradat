/**
 * What apps do with large documents, piece by piece. Each piece must not go through all the others again: twice as many
 * are twice the work, and not four times.
 */

import { countCalls } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addNote, addReply } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import {
  getAnnotations,
  type PdfAnnotation,
  type PdfLink,
  removeAnnotation,
} from "../annotations/annotation";
import { addListBox, addTextField } from "../forms/add-field";
import { getFields } from "../forms/get-fields";
import { updateField } from "../forms/update-field";
import { drawText } from "../graphics/draw-text";
import type { TextContent } from "../graphics/text-layout";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import { addBookmark, getBookmarks, updateBookmark } from "./bookmarks";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { getXmpProperties, updateXmpProperties } from "./info-entries";
import { loadPdf } from "./load";
import { extractPages } from "./merge";
import { addPage, removePage } from "./pages";
import { savePdf } from "./save";

const COLORS = ["#000", "#c00"] as const;

const place = { x: 10, y: 10, width: 50, height: 12 };

const numbers = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

function withPages(count: number): PdfDocument {
  const pdf = createPdf();

  numbers(count).forEach(() => addPage(pdf));

  return pdf;
}

const withFields = (count: number): PdfDocument => {
  const pdf = withPages(count);

  pdf.pages.forEach((page, i) => addTextField(pdf, { name: `f${i}`, page, ...place }));

  return loadPdf(savePdf(pdf));
};

const divide = (pdf: PdfDocument): PdfDocument[] => pdf.pages.map((_, i) => extractPages(pdf, [i]));

/** How much more work it is for twice as many */
const growth = (callsFor: (count: number) => number): number => callsFor(80) / callsFor(40);

describe("dividing a document into its pages", () => {
  // Each page went through the names of all links in the document, and 2000 pages took 3 seconds
  it("only looks for the names that the links of a page have", () => {
    const callsFor = (count: number): number => {
      const pdf = withPages(count);
      const key = (i: number) => PdfString.ofText(`s${1000 + i}`);

      pdf.catalog.set(
        "Names",
        new PdfDict({
          Dests: new PdfDict({
            Names: pdf.pages.flatMap(({ ref }, i) => [key(i), [ref, PdfName.of("Fit")]]),
          }),
        }),
      );

      for (const [i, page] of pdf.pages.entries()) {
        addLink(page, { area: place, target: { page } }).dict.set("Dest", key(i));
      }

      let parts: PdfDocument[] = [];
      const calls = countCalls(Map.prototype, "set", () => (parts = divide(pdf)));

      for (const { pages } of parts) {
        const [link] = getAnnotations(pages[0]) as PdfLink[];

        expect(link.target?.page).toBe(pages[0]);
      }

      return calls;
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });

  // It read the whole form again for each page
  it("only looks at the fields of a page", () => {
    const callsFor = (count: number): number => {
      const pdf = withFields(count);
      let parts: PdfDocument[] = [];
      const calls = countCalls(PdfDict.prototype, "text", () => (parts = divide(pdf)));

      expect(parts.flatMap(getFields).map(({ name }) => name)).toEqual(
        numbers(count).map(i => `f${i}`),
      );

      return calls;
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });

  // It read all that a bookmark has, and went through those below it once for each level above
  it("does not read more of the bookmarks than where they lead to", () => {
    const pdf = withPages(200);
    let parent: Parameters<typeof addBookmark>[0] = pdf;

    for (const [i, page] of pdf.pages.entries()) {
      const bookmark = addBookmark(parent, `${i}`, { target: { page } });

      parent = i % 10 === 9 ? pdf : bookmark;
    }

    const calls = countCalls(PdfDict.prototype, "get", () => extractPages(pdf, [199]));

    // It was 28 times for each of them
    expect(calls / 200).toBeLessThan(6);
  });
});

describe("text on many pages", () => {
  // What was left was read again for each page
  it("is only read once", () => {
    const callsFor = (count: number): number => {
      const pdf = createPdf();
      const parts = numbers(count * 20).map(i => ({
        text: "some words ",
        color: COLORS[i % 2],
      }));

      return countCalls(String.prototype, "normalize", () => {
        for (let rest: TextContent | undefined = parts; rest;) {
          const box = { width: 200, height: 40 };

          ({ rest } = drawText(addPage(pdf), { text: rest, x: 9, y: 9 }, box));
        }
      });
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });
});

describe("forms with many fields", () => {
  // To find out if there is a group with the name, it looked at all others
  it("get new groups without a look at the others", () => {
    const callsFor = (count: number): number => {
      const pdf = withPages(1);
      const calls = countCalls(PdfDict.prototype, "text", () => {
        for (const i of numbers(count)) {
          addTextField(pdf, { name: `rows.r${i}.name`, page: pdf.pages[0], ...place });
        }
      });

      expect(pdf.catalog.dict("AcroForm")?.array("Fields")).toHaveLength(1);

      return calls;
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });

  it("lose the fields of a page without a look at the others", () => {
    const callsFor = (count: number): number => {
      const pdf = withFields(count);

      expect(getFields(pdf)).toHaveLength(count);

      const calls = countCalls(Array.prototype, "filter", () => {
        while (pdf.pages.length > 1) {
          removePage(pdf, pdf.pages[0]);
        }
      });

      expect(getFields(pdf).map(({ name }) => name)).toEqual([`f${count - 1}`]);

      return calls;
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });

  // All options were read again for each one. 4000 took 3 seconds
  it("can have a list with many options that are chosen", () => {
    const pdf = withPages(1);
    const options = numbers(200).map(i => ({ value: `v${i}`, label: `Label ${i}` }));
    const list = addListBox(
      pdf,
      { name: "list", page: pdf.pages[0], ...place, options },
      { multiple: true },
    );
    const values = options.map(({ value }) => value);
    const calls = countCalls(PdfDict.prototype, "get", () => updateField(list, { value: values }));

    expect(list.value).toEqual(values);
    expect(calls).toBeLessThan(100);
  });
});

describe("many changes one by one", () => {
  // The list was read from its start for each of them. 8000 took 2 seconds
  it("find bookmarks that do not say what is in front of them", () => {
    const callsFor = (count: number): number => {
      const pdf = withPages(1);

      numbers(count).forEach(i => addBookmark(pdf, String(i)).dict.delete("Prev"));

      return countCalls(PdfDict.prototype, "dict", () => {
        for (const bookmark of getBookmarks(pdf)) {
          updateBookmark(bookmark, { bold: true });
        }
      });
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });

  // All of the metadata was read again for each property. 8000 took 20 seconds
  it("set properties of the metadata all at once", () => {
    const callsFor = (count: number): number => {
      const pdf = withPages(1);
      const values = Object.fromEntries(numbers(count).map(i => [`p${i}`, "a"]));
      const set = { namespace: "urn:example", prefix: "ex", description: "Example" };

      updateXmpProperties(pdf, { ...set, values });

      const changed = Object.fromEntries(numbers(count).map(i => [`p${i}`, "b"]));
      const calls = countCalls(String.prototype, "split", () =>
        updateXmpProperties(pdf, { ...set, values: changed }),
      );

      expect(getXmpProperties(pdf, set.namespace)).toEqual(changed);

      return calls;
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });
});

describe("answers to answers", () => {
  // The whole page was read once more for each level
  it("go with the first comment, all at once", () => {
    const callsFor = (count: number): number => {
      const pdf = withPages(1);
      const [page] = pdf.pages;
      const first = addNote(page, { x: 1, y: 1, contents: "first" });
      const other = addNote(page, { x: 1, y: 1, contents: "other" });

      numbers(count).reduce((last: PdfAnnotation) => addReply(last, "yes"), first);

      const calls = countCalls(PdfDict.prototype, "dict", () => removeAnnotation(page, first));

      expect(getAnnotations(page)).toEqual([other]);

      return calls;
    };

    expect(growth(callsFor)).toBeLessThan(2.1);
  });
});
