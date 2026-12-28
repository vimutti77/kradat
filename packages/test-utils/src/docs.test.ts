/** Runs every example of the documentation, so that none of them can go out of date. */

import { thaiBreak } from "@kradat/plugin-thai-break";
import { describe, it } from "bun:test";
import * as kradat from "kradat";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { makeTrueType } from "./make-font";
import { makePng } from "./make-image";

const { Font, PDF } = kradat;
const files = [
  "README.md",
  "packages/plugin-thai-break/README.md",
  ...readdirSync("docs").map(file => join("docs", file)),
];
const docs = files.map(file => ({ file, text: readFileSync(file, "utf8") }));

const chars = [...new Set(docs.map(({ text }) => text).join("") + "…")].filter(char => char > " ");
const fontFile = makeTrueType([
  { width: 500 },
  { chars: " ", width: 300 },
  ...chars.map(char => ({ chars: char, width: /\p{M}/u.test(char) ? 0 : 500 })),
]);

/** A document with a form that is not filled in. */
function makeForm(): Uint8Array {
  const pdf = PDF.create();
  const place = { page: pdf.addPage(), x: 40, y: 40, width: 200, height: 20 };

  pdf.form.addText("customer.name", place);
  pdf.form.addDropdown("customer.type", { ...place, options: ["Person", "Company"] });
  pdf.form.addCheckbox("agree", place);
  pdf.form.addRadioGroup("delivery", {
    options: [
      { ...place, value: "post" },
      { ...place, value: "pickup" },
    ],
  });

  return pdf.save();
}

/** What the examples take for granted. */
function samples(): Record<string, unknown> {
  const pdf = PDF.create();
  const page = pdf.addPage();

  page.drawText("Water bill INV-001", { x: 40, y: 40 });

  const other = PDF.create();

  other.addPage().drawText("Water bill INV-001", { x: 40, y: 40 });
  other.addPage();
  other.addPage();

  const file = other.save();

  other.protect({ userPassword: "secret" });

  return {
    ...kradat,
    thaiBreak,
    pdf,
    page,
    file,
    otherFile: file,
    protectedFile: other.save(),
    formFile: makeForm(),
    fontFile,
    thaiFont: Font.load(fontFile),
    logo: makePng({
      width: 1,
      height: 1,
      bits: 8,
      type: 0,
      data: deflateSync(Uint8Array.of(0, 128)),
    }),
    longText: "ค่าน้ำ and more ".repeat(100),
    console: { log: () => undefined },
  };
}

for (const { file, text } of docs) {
  const examples = [...text.matchAll(/^```ts\n(.*?)^```/gms)];

  if (examples.length === 0) {
    continue;
  }

  describe(file.replaceAll("\\", "/"), () => {
    for (const [, code] of examples) {
      it(code.trim().split("\n", 1)[0], () => {
        const given = samples();
        // In a block of its own, an example can use the same names
        const body = `"use strict"; { ${code.replace(/^import .* from "(?:kradat|@kradat\/.*)";$/gm, "")} }`;

        // The examples are ours, and are not files that could be imported
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        new Function(...Object.keys(given), body)(...Object.values(given));
      });
    }
  });
}
