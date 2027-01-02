import { bytesOf, makePdf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addNote } from "../annotations/add-comments";
import { addSignatureField, addTextField } from "../forms/add-field";
import { fillForm } from "../forms/fill-form";
import { getField, getSignatureField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { drawText } from "../graphics/draw-text";
import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import { addBookmark } from "./bookmarks";
import type { PdfDocument } from "./document";
import { loadPdf, type LoadPdfOptions } from "./load";
import { addPage } from "./pages";
import { protectPdf } from "./protect";
import { savePdf } from "./save";
import { type AllowedChanges, saveSignedPdf } from "./save-signed";
import { updateInfo } from "./update-info";

const OBJECTS = {
  1: "<</Type/Catalog/Pages 2 0 R>>",
  2: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 200 200]>>",
  3: "<</Type/Page/Parent 2 0 R>>",
  4: "<</Type/Page/Parent 2 0 R>>",
};

const place = { x: 10, y: 10, width: 80, height: 20 };

/** Has the entries of a signature, but no bytes that anybody could check */
const signAs = (
  pdf: PdfDocument,
  field: string,
  allowedChanges?: AllowedChanges,
): Promise<Uint8Array> =>
  saveSignedPdf(
    pdf,
    {
      entries: {
        Filter: PdfName.of("Adobe.PPKLite"),
        SubFilter: PdfName.of("adbe.pkcs7.detached"),
      },
      size: 10,
      sign: () => Promise.resolve(bytesOf("signature")),
    },
    { field, allowedChanges },
  );

/** Signed by the seller, with a field to fill in, and one for another signature */
async function makeSigned(
  allowedChanges?: AllowedChanges,
  prepare: (pdf: PdfDocument) => void = () => undefined,
): Promise<Uint8Array> {
  const pdf = loadPdf(makePdf({ objects: OBJECTS }));
  const [page] = pdf.pages;

  addTextField(pdf, { name: "name", page, ...place });
  addSignatureField(pdf, { name: "seller", page });
  addSignatureField(pdf, { name: "buyer", page });
  prepare(pdf);

  return signAs(pdf, "seller", allowedChanges);
}

/** What an app hears when it saves a file with changes */
function heard(
  file: Uint8Array,
  change: (pdf: PdfDocument) => unknown,
  options: LoadPdfOptions = {},
): string[] {
  const told: string[] = [];
  const pdf = loadPdf(file, { ...options, onError: ({ message }) => told.push(message) });

  change(pdf);
  savePdf(pdf);

  return told;
}

const write = ({ pages: [page] }: PdfDocument) => drawText(page, { text: "Hi", x: 9, y: 9 });
const fill = (pdf: PdfDocument) => fillForm(pdf, { name: "Mali" });

describe("changes that a signature does not allow", () => {
  it("are an error during development, and a warning in production", async () => {
    const pdf = loadPdf(await makeSigned());
    const { NODE_ENV } = process.env;
    const { warn } = console;
    const warnings: string[] = [];

    console.warn = (text: string) => warnings.push(text);

    fill(pdf);

    try {
      let error: unknown;

      try {
        savePdf(pdf);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(PdfError);
      expect((error as PdfError).code).toBe("invalid-use");
      expect((error as PdfError).message).toBe(
        'The signature "seller" does not allow these changes: the field "name". To allow changes like these, sign the document with the option `allowedChanges`',
      );

      process.env.NODE_ENV = "production";

      const file = savePdf(pdf);

      expect(warnings).toEqual([
        `kradat: ${(error as PdfError).message}. Kradat saves the changes, and the signature is no longer valid`,
      ]);
      expect(getField(loadPdf(file), "name")?.value).toBe("Mali");
    } finally {
      process.env.NODE_ENV = NODE_ENV;
      console.warn = warn;
    }
  });

  it("are not those that it does allow", async () => {
    const [signed, forms, comments] = [
      await makeSigned(),
      await makeSigned("forms"),
      await makeSigned("comments"),
    ];
    const note = (pdf: PdfDocument) => addNote(pdf.pages[1], { x: 9, y: 9, contents: "New" });

    for (const file of [signed, forms, comments]) {
      expect(heard(file, () => undefined)).toEqual([]);
      expect(heard(file, pdf => updateInfo(pdf, { title: "New" }))).toEqual([]);
    }

    expect(heard(forms, fill)).toEqual([]);
    expect(heard(comments, fill)).toEqual([]);
    expect(heard(comments, note)).toEqual([]);
    expect(heard(forms, note)[0]).toContain(": the comments or links on page 2. To allow");
  });

  it("are named, but not all of them", async () => {
    const file = await makeSigned("comments");

    expect(heard(file, write)).toEqual([
      'The signature "seller" does not allow these changes: page 1. Make these changes before the document is signed',
    ]);
    expect(heard(file, pdf => addBookmark(pdf, "New"))[0]).toContain(
      ': "Outlines" of the document. Make',
    );

    const [message] = heard(file, pdf => {
      for (let i = 0; i < 20; i++) {
        addPage(pdf);
      }
    });

    expect(message).toContain("page 3, page 4");
    expect(message).toContain(" and others. ");
    expect(message).not.toContain("page 20");
  });

  it("are found before the next signature, which is not made then", async () => {
    const pdf = loadPdf(await makeSigned());

    fill(pdf);

    let message = "";

    await signAs(pdf, "buyer").catch((error: PdfError) => {
      ({ message } = error);
    });

    expect(message).toContain(
      'The signature "seller" does not allow these changes: the field "name"',
    );
    expect(getSignatureField(pdf, "buyer").signature).toBeUndefined();

    const other = loadPdf(await makeSigned("forms"));

    fill(other);
    await signAs(other, "buyer");
    expect(getSignatureField(other, "buyer").signature).toBeDefined();
  });

  // Only the first signature can have this option, so sign() refused what the message said
  it("do not advise an option that the next signature cannot have", async () => {
    const pdf = loadPdf(await makeSigned("forms"));
    const twice = await signAs(pdf, "buyer");

    expect(
      heard(twice, ({ pages: [page] }) => addNote(page, { contents: "Hi", x: 9, y: 9 })),
    ).toEqual([
      'The signatures "seller", "buyer" do not allow these changes: the comments or links on page 1. Make these changes before the document is signed',
    ]);
  });

  it("are found by all signatures that they concern, and only once", async () => {
    const told: string[] = [];
    const pdf = loadPdf(await makeSigned(), { onError: ({ message }) => told.push(message) });

    await signAs(pdf, "buyer");
    expect(told).toEqual([]);
    write(pdf);
    savePdf(pdf);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(
      'The signatures "seller", "buyer" do not allow these changes: page 1.',
    );

    // What a file has already is not what this app did
    const file = savePdf(pdf);

    expect(heard(file, () => undefined)).toEqual([]);
    expect(heard(file, pdf => updateInfo(pdf, { title: "New" }))).toEqual([]);
  });

  it("are also those of a locked field", async () => {
    const file = await makeSigned("forms", pdf => {
      getSignatureField(pdf, "seller").dict.set(
        "Lock",
        new PdfDict({ Action: PdfName.of("Include"), Fields: [PdfString.ofText("name")] }),
      );
    });

    expect(heard(file, fill)[0]).toContain('does not allow these changes: the field "name"');
  });

  it("are found in protected documents", async () => {
    const file = await makeSigned("forms", pdf => protectPdf(pdf, { userPassword: "secret" }));

    expect(heard(file, fill, { password: "secret" })).toEqual([]);
    expect(heard(file, write, { password: "secret" })[0]).toContain("changes: page 1.");
  });

  it("do not matter if the signature is removed, or a new file is written", async () => {
    const file = await makeSigned();
    const warnings: string[] = [];

    expect(
      heard(file, pdf => {
        write(pdf);
        removeField(pdf, getSignatureField(pdf, "seller"));
      }),
    ).toEqual([]);

    const pdf = loadPdf(file, { onWarning: ({ message }) => warnings.push(message) });

    write(pdf);
    savePdf(pdf, { incremental: false });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("saved as a new file");
  });
});
