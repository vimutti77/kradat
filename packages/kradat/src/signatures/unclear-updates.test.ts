import { bytesOf, makePdf, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { addNote } from "../annotations/add-comments";
import { getAnnotations, removeAnnotation } from "../annotations/annotation";
import { loadPdf } from "../document/load";
import { savePdf } from "../document/save";
import { checkSignatures } from "./check-signatures";
import { loadP12 } from "./p12";
import { sign } from "./sign";

const signer = await loadP12(
  readFileSync("packages/kradat/fixtures/signatures/p256-3des.p12"),
  "secret",
);

const signed = textOf(
  await sign(
    loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R>>",
          2: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/Resources<</Font<</F 6 0 R>>>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 5 0 R>>",
          // Object 90 is missing
          4: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents[5 0 R 90 0 R]>>",
          5: streamSource("BT /F 12 Tf 20 100 Td (Pay 100) Tj ET"),
          6: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
        },
      }),
    ),
    signer,
    { incremental: true },
  ),
);

/** What the newest object with this number says */
const valueOf = (num: number): string =>
  signed.split(`\n${num} 0 obj\n`).at(-1)!.split("\nendobj")[0];

const page = valueOf(3);
const size = Number([...signed.matchAll(/\/Size (\d+)/g)].at(-1)![1]);
const evil = streamSource("BT /F 12 Tf 20 100 Td (Pay 900000) Tj ET");

const objectOf = (num: number, value: string): string => `${num} 0 obj\n${value}\nendobj\n`;
const rowOf = (pos: number, kind = "n", gen = 0): string =>
  `${String(pos).padStart(10, "0")} ${String(gen).padStart(5, "0")} ${kind} \n`;

interface Update {
  /** What stands in front of the table */
  body?: string;
  /** The entries of the table. Defaults to all objects of the body */
  rows?: (positionOf: (part: string) => number) => string;
  trailer?: string;
  end?: string;
}

/** Write an update by hand, as somebody would who wants to deceive. */
function updated(file: string, { body = "", trailer = "", end = "", ...more }: Update): string {
  const positionOf = (part: string): number => file.length + body.indexOf(part);
  const all = (): string =>
    [...body.matchAll(/^(\d+) 0 obj$/gm)]
      .map(({ 1: num, index }) => `${num} 1\n${rowOf(file.length + index)}`)
      .join("");
  const [, previous] = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(file)!;

  return (
    `${file}${body}xref\n${more.rows?.(positionOf) ?? all()}trailer\n` +
    `<</Size 100/Root 1 0 R/Prev ${previous}${trailer}>>\n` +
    `startxref\n${file.length + body.length}\n%%EOF\n${end}`
  );
}

async function changesOf(file: string): Promise<string[]> {
  const [{ laterChanges, problems }] = await checkSignatures(bytesOf(file));
  const changes = laterChanges.map(change => Object.values(change).join(" "));

  expect(problems.includes("later-changes")).toBe(changes.some(change => change !== "info"));

  return changes;
}

describe("updates that programs read in different ways", () => {
  // checkSignatures() compared only what Kradat reads itself, and repaired the rest without a word. Other programs repaired
  // the same file in another way, and showed what the signer has never seen
  const cases: Record<string, string> = {
    "an object without an entry": updated(signed, { body: objectOf(5, evil), rows: () => "0 0\n" }),
    "a wrong position, and an object without an entry": updated(signed, {
      body: objectOf(5, evil),
      rows: () => `3 1\n${rowOf(3)}`,
    }),
    "an entry that leads to another object": updated(signed, {
      body: objectOf(size, evil),
      rows: at => `5 1\n${rowOf(at(`${size} 0 obj`))}${size} 1\n${rowOf(at(`${size} 0 obj`))}`,
    }),
    "fewer entries than the table promises": updated(signed, {
      body: objectOf(5, evil),
      rows: () => `0 5\n${rowOf(0, "f", 65535)}`,
    }),
    "two entries for the same object": updated(signed, {
      body: objectOf(5, evil),
      rows: at => `5 1\n${rowOf(at("5 0 obj"))}5 1\n${rowOf(signed.indexOf("\n5 0 obj") + 1)}`,
    }),
    "entries that are not 20 bytes long": updated(signed, {
      body: objectOf(3, page),
      rows: at => `3 1\n${at("3 0 obj")} 0 n\n`,
    }),
    "a stream with entries that is not there": updated(signed, {
      rows: () => "0 0\n",
      trailer: "/XRefStm 5",
    }),
    "an object in the data of a stream": updated(signed, {
      body: objectOf(size, streamSource(`endstream\nendobj\n${objectOf(5, evil)}`)),
      rows: at => `${size} 1\n${rowOf(at(`${size} 0 obj`))}`,
    }),
    "an object in a text": updated(signed, {
      body: objectOf(size, `(\n${objectOf(5, "[(Pay 900000)]").replaceAll(/[()]/g, "\\$&")})`),
      rows: at => `${size} 1\n${rowOf(at(`${size} 0 obj`))}`,
    }),
    "a table that goes back to the object before": updated(
      updated(signed, { body: objectOf(5, evil) }),
      { rows: () => `5 1\n${rowOf(signed.indexOf("\n5 0 obj") + 1)}` },
    ),
    "the same key twice": updated(signed, {
      body: objectOf(size, evil) + objectOf(3, page.replace("<<", `<</Contents ${size} 0 R`)),
    }),
    "the same key with nothing and with a value": updated(signed, {
      body: objectOf(3, page.replace("<<", "<</Contents null")),
    }),
    "a wrong length": updated(signed, {
      body: objectOf(5, valueOf(5).replace(/\/Length \d+/, "/Length 5")),
    }),
    "a number with a sign inside": updated(signed, {
      body: objectOf(3, page.replace("200 200]", "200 20-0]")),
    }),
    "a reference with another generation": updated(signed, {
      body: objectOf(3, page.replace("5 0 R", "5 1 R")),
    }),
    "an object with another generation": updated(signed, {
      body: `5 1 obj\n${valueOf(5)}\nendobj\n`,
      rows: at => `5 1\n${rowOf(at("5 1 obj"), "n", 1)}`,
    }),
    "another trailer": updated(signed, {
      body: `${objectOf(size, "<</Pages 2 0 R>>")}trailer\n<</Root ${size} 0 R>>\n`,
      rows: at => `${size} 1\n${rowOf(at(`${size} 0 obj`))}`,
    }),
    "another catalog": updated(signed, {
      body: objectOf(size, "<</Type/Catalog/Pages 2 0 R>>"),
    }),
    "a size that leaves out objects": updated(signed, {
      body: objectOf(3, page),
      trailer: "/Size 4",
    }),
    "an end in front of the last table": updated(signed, { body: objectOf(3, page) }).replace(
      /%%EOF\n$/,
      "",
    ),
  };

  for (const [name, file] of Object.entries(cases)) {
    it(`are later changes: ${name}`, async () => {
      expect(await changesOf(file)).toContain("other");
    });
  }

  it("are compared with what a later update removed again", async () => {
    // Nothing leads to object 90 by the tables. But who searches the file finds it, and the page names it
    const added = updated(signed, { body: objectOf(90, evil) });
    const removed = updated(added, { rows: () => `90 1\n${rowOf(0, "f", 1)}` });

    expect(await changesOf(added)).toEqual(["page 1"]);
    expect(await changesOf(removed)).toEqual(["page 1"]);
  });
});

describe("updates that all programs read in the same way", () => {
  it("are fine", async () => {
    const note =
      "<</Type/Annot/Subtype/Text/Rect[0 0 9 9]/Contents(See 12 0 obj, or the trailer)>>";
    const cases: Record<string, [string[], string]> = {
      "nothing new": [[], updated(signed, { body: objectOf(3, page) })],
      // The entry with nothing counted as a second one with its name
      "an entry with nothing": [
        [],
        updated(signed, { body: objectOf(3, page.replace("<<", "<</Thumb null")) }),
      ],
      "several times": [
        [],
        updated(updated(signed, { body: objectOf(3, page) }), { body: objectOf(3, page) }),
      ],
      "no spaces at the end of entries": [
        [],
        updated(signed, { body: objectOf(3, page) }).replaceAll(/ ([nf]) \n/g, " $1\n"),
      ],
      "white space behind the file": [
        [],
        updated(signed, { body: objectOf(3, page), end: "\r\n\0" }),
      ],
      "a text about objects": [
        ["comment 0"],
        updated(signed, {
          body:
            objectOf(size, note) + objectOf(3, page.replace("/Annots[", `/Annots[${size} 0 R `)),
        }),
      ],
    };

    expect(page).toContain("/Annots[");

    for (const [name, [expected, file]] of Object.entries(cases)) {
      expect([name, await changesOf(file)]).toEqual([name, expected]);
    }
  });

  it("are fine if Kradat removes again what it has added", async () => {
    const pdf = loadPdf(bytesOf(signed), { onError() {}, onWarning() {} });

    addNote(pdf.pages[0], { x: 0, y: 0, contents: "New" });

    const added = loadPdf(savePdf(pdf), { onError() {}, onWarning() {} });
    const [target] = added.pages;

    removeAnnotation(target, getAnnotations(target)[0]);

    const [{ laterChanges }] = await checkSignatures(savePdf(added));

    expect(laterChanges).toEqual([]);
  });
});
