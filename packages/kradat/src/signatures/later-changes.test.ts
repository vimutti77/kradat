import { bytesOf, makePdf, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { addNote } from "../annotations/add-comments";
import { getAnnotations, removeAnnotation } from "../annotations/annotation";
import { addAttachment } from "../document/attachments";
import { addBookmark } from "../document/bookmarks";
import { createPdf } from "../document/create";
import type { PdfDocument } from "../document/document";
import { loadPdf, type LoadPdfOptions } from "../document/load";
import { addPage, removePage } from "../document/pages";
import { savePdf } from "../document/save";
import { type AllowedChanges, saveSignedPdf } from "../document/save-signed";
import { updateInfo } from "../document/update-info";
import { updatePage } from "../document/update-page";
import { updatePdf } from "../document/update-pdf";
import { addSignatureField, addTextField } from "../forms/add-field";
import { fillForm } from "../forms/fill-form";
import { getField, getSignatureField, getTextField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { updateField } from "../forms/update-field";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import {
  deref,
  PdfDict,
  PdfName,
  type PdfRef,
  type PdfStream,
  PdfString,
  type PdfValue,
} from "../syntax/values";
import { checkSignatures, type SignatureCheck } from "./check-signatures";
import { loadP12 } from "./p12";
import { sign } from "./sign";

const signer = await loadP12(
  readFileSync("packages/kradat/fixtures/signatures/p256-3des.p12"),
  "secret",
);

/** Two pages with a font in common, and an object 9 that is missing although a page names it */
const OBJECTS: Record<number, string> = {
  1: "<</Type/Catalog/Pages 2 0 R/StructTreeRoot 10 0 R/OpenAction[3 0 R/Fit]>>",
  2: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 200 200]/Resources<</Font<</F 6 0 R>>>>>>",
  3: "<</Type/Page/Parent 2 0 R/Contents 5 0 R/StructParents 0>>",
  4: "<</Type/Page/Parent 2 0 R/Contents[5 0 R 9 0 R]>>",
  5: streamSource("BT /F 12 Tf 20 100 Td (Pay 100) Tj ET"),
  6: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  10: "<</Type/StructTreeRoot/K[11 0 R]/ParentTree<</Nums[0[12 0 R]]>>/ParentTreeNextKey 1>>",
  11: "<</Type/StructElem/S/Document/P 10 0 R/K[12 0 R]>>",
  12: "<</Type/StructElem/S/P/P 11 0 R/Pg 3 0 R/K 0>>",
};

const place = { x: 10, y: 10, width: 80, height: 20 };

/** A form that one person has to fill in, and two have to sign */
function makeForm(objects = OBJECTS, options: LoadPdfOptions = {}): PdfDocument {
  const pdf = loadPdf(makePdf({ objects }), options);
  const [page] = pdf.pages;

  addTextField(pdf, { name: "name", page, ...place });
  addTextField(pdf, { name: "address.city", page, ...place, y: 40 });
  addSignatureField(pdf, { name: "seller", page }, { ...place, y: 70 });
  addSignatureField(pdf, { name: "buyer", page }, { ...place, y: 100 });
  addNote(page, { x: 150, y: 10, contents: "Please sign" });

  return pdf;
}

interface Scenario {
  document?: PdfDocument;
  allowedChanges?: AllowedChanges;
  /** Whether the first signature leaves the file as it is */
  incremental?: boolean;
}

/** Sign, change something in the signed file, and see what the first signature says to that. */
async function changed(
  change: (pdf: PdfDocument) => unknown,
  { document = makeForm(), ...options }: Scenario = {},
): Promise<SignatureCheck & { list: string[] }> {
  const told: string[] = [];
  const pdf = loadPdf(await sign(document, signer, { field: "seller", ...options }), {
    onError: ({ message }) => told.push(message),
  });

  await change(pdf);

  const [first] = await checkSignatures(savePdf(pdf));

  // Whoever saves the file hears of the same changes
  expect(told.some(message => message.includes("not allow these changes"))).toBe(
    first.problems.includes("later-changes"),
  );

  return { ...first, list: first.laterChanges.map(item => Object.values(item).join(" ")).sort() };
}

const stampOf = (pdf: PdfDocument, text: string) => {
  const stamp = createStamp(pdf, { width: 80, height: 20 });

  drawText(stamp, { text, x: 0, y: 0 });

  return stamp;
};

const objectOf = (pdf: PdfDocument, ref: PdfRef | undefined): PdfDict => ref?.value as PdfDict;

const signAs = (pdf: PdfDocument, field: string): Promise<Uint8Array> =>
  sign(pdf, signer, { field });

describe("later changes", () => {
  it("are found wherever they are", async () => {
    const cases: [string[], (pdf: PdfDocument) => unknown][] = [
      [[], () => undefined],
      [["info"], pdf => updateInfo(pdf, { title: "Another title" })],
      [["field name"], pdf => fillForm(pdf, { name: "Mali" })],
      [["field address.city"], pdf => fillForm(pdf, { "address.city": "Chiang Mai" })],
      [["comment 1"], pdf => addNote(pdf.pages[1], { x: 0, y: 0, contents: "New" })],
      [["comment 0"], pdf => getAnnotations(pdf.pages[0])[0].dict.set("Contents", undefined)],
      [["comment 0"], pdf => removeAnnotation(pdf.pages[0], getAnnotations(pdf.pages[0])[0])],
      // With the values that it has already
      [
        [],
        ({ pages: [page] }) =>
          updatePage(page, { rotation: page.rotation, mediaBox: page.mediaBox }),
      ],
      [["page 0"], pdf => updatePage(pdf.pages[0], { rotation: 90 })],
      [["page 1"], pdf => drawText(pdf.pages[1], { text: "not", x: 60, y: 80 })],
      [["other Pages", "page 2"], pdf => addPage(pdf)],
      [["other Pages", "page 1"], pdf => removePage(pdf, pdf.pages[1])],
      [["other Outlines"], pdf => addBookmark(pdf, "New", { target: { page: pdf.pages[0] } })],
      [["other Names"], pdf => addAttachment(pdf, { name: "new.txt", data: new Uint8Array(1) })],
      [["other Lang"], pdf => updatePdf(pdf, { language: "th" })],
      // To another page, which itself is the same
      [
        ["other OpenAction"],
        pdf => pdf.catalog.set("OpenAction", [pdf.pages[1].ref, PdfName.of("Fit")]),
      ],
      // What comes last is on top
      [["page 0"], pdf => pdf.pages[0].dict.array("Annots")?.reverse()],
      // One that was covered can be on top as well, if it is there again. Nobody heard of that
      [["page 0"], ({ pages: [{ dict }] }) => dict.array("Annots")?.push(dict.array("Annots")![0])],
    ];

    for (const [expected, change] of cases) {
      const { list, isIntact } = await changed(change);

      expect(list).toEqual(expected);
      expect(isIntact).toBe(expected.join() === "" || expected.join() === "info");
    }
  });

  it("are found in what pages refer to", async () => {
    const font = (pdf: PdfDocument) => objectOf(pdf, pdf.objects.ref(6));
    const tree = (pdf: PdfDocument) => objectOf(pdf, pdf.objects.ref(2));
    const cases: [string[], (pdf: PdfDocument) => unknown][] = [
      [["page 0", "page 1"], pdf => font(pdf).set("BaseFont", PdfName.of("Symbol"))],
      [["page 0", "page 1"], pdf => tree(pdf).set("MediaBox", [0, 0, 200, 90])],
      [["other Pages"], pdf => tree(pdf).set("Count", 1)],
      // Object 9 did not exist when the document was signed, but the page shows it
      [["page 1"], pdf => pdf.objects.set(pdf.objects.ref(9), pdf.objects.ref(5).value)],
      [
        ["page 0", "page 1"],
        pdf => (pdf.objects.ref(5).value as PdfStream).setData(new Uint8Array(1)),
      ],
    ];

    for (const [expected, change] of cases) {
      // In a new file, nothing leads to an object that is missing
      const { list, problems } = await changed(change, { incremental: true });

      expect(list).toEqual(expected);
      expect(problems).toEqual(["later-changes"]);
    }
  });

  it("can be more signatures", async () => {
    const existing = await changed(pdf => signAs(pdf, "buyer"));
    const added = await changed(pdf => signAs(pdf, "witness"));
    const below = await changed(pdf => signAs(pdf, "witnesses.first"));
    const looks = await changed(pdf => {
      updateField(getSignatureField(pdf, "buyer"), { stamp: stampOf(pdf, "Signed") });

      return signAs(pdf, "buyer");
    });

    expect(existing.list).toEqual(["signature buyer"]);
    expect(added.list).toEqual(["signature witness"]);
    expect(below.list).toEqual(["signature witnesses.first"]);
    expect(looks.list).toEqual(["signature buyer"]);

    for (const { isIntact } of [existing, added, below, looks]) {
      expect(isIntact).toBe(true);
    }
  });

  it("can be timestamps for the whole document", async () => {
    const { list, isIntact } = await changed(
      pdf =>
        saveSignedPdf(pdf, {
          size: 10,
          entries: {
            Type: PdfName.of("DocTimeStamp"),
            SubFilter: PdfName.of("ETSI.RFC3161"),
          },
          sign: () => Promise.resolve(new Uint8Array(1)),
        }),
      { allowedChanges: "nothing" },
    );

    expect(list).toEqual(["timestamp Signature1"]);
    expect(isIntact).toBe(true);
  });

  // Whoever adds the field chooses its place and its drawing, which can cover all of the page. The signature that
  // certified the page stayed valid, also for a timestamp that is none
  it("cannot be new signatures that people can see, if the document is certified", async () => {
    const cover = (pdf: PdfDocument, page = pdf.pages[1]): void => {
      const area = { x: 0, y: 0, width: 200, height: 200 };

      updateField(addSignatureField(pdf, { name: "new", page }, area), {
        stamp: stampOf(pdf, "Pay 900"),
      });
    };
    const signNew = (pdf: PdfDocument): Promise<Uint8Array> => {
      cover(pdf);

      return signAs(pdf, "new");
    };
    const timestampNew = (pdf: PdfDocument): void => {
      cover(pdf);
      getSignatureField(pdf, "new").dict.set(
        "V",
        new PdfDict({
          SubFilter: PdfName.of("ETSI.RFC3161"),
          Contents: new PdfString(new Uint8Array(1), true),
        }),
      );
    };

    for (const change of [signNew, timestampNew]) {
      for (const [allowedChanges, isFine] of [
        [undefined, true],
        ["forms", false],
        ["comments", false],
      ] as const) {
        const { laterChanges, isIntact } = await changed(change, { allowedChanges });

        expect(laterChanges).toEqual([{ type: "signature", field: "new", page: 1 }]);
        expect(isIntact).toBe(isFine);
      }
    }

    const { list, isIntact } = await changed(timestampNew, { allowedChanges: "nothing" });

    expect(list).toEqual(["signature new 1"]);
    expect(isIntact).toBe(false);

    // The one who certified the document has seen this place
    const known = await changed(pdf => signAs(pdf, "buyer"), { allowedChanges: "forms" });

    expect(known.list).toEqual(["signature buyer"]);
    expect(known.isIntact).toBe(true);
  });

  // The field was taken for a new signature, and nobody looked if this place belongs to it
  it("are found at places that only say that they belong to a signature", async () => {
    const { list } = await changed(async pdf => {
      await signAs(pdf, "witness");

      const { dict } = getSignatureField(pdf, "witness");
      const fields = pdf.catalog.dict("AcroForm")!;

      // Not listed, so that only the page leads to it
      fields.set("Fields", fields.array("Fields")!.slice(0, -1));
      pdf.pages[0].dict.set("Annots", pdf.pages[0].dict.array("Annots")!.slice(0, -1));
      pdf.pages[1].dict.set("Annots", [
        pdf.objects.add(
          new PdfDict({
            ...{ Subtype: PdfName.of("Widget"), Rect: [0, 0, 200, 200] },
            Parent: pdf.objects.refOf(dict),
            AP: new PdfDict({ N: stampOf(pdf, "Pay 900").ref }),
          }),
        ),
      ]);
    });

    expect(list).toContain("page 1");
  });

  // The timestamp of the level B-LTA did not say what it allows, so it forbade what the signature before it allows
  it("are fine for signatures that say nothing, if the one who certified the document allows them", async () => {
    for (const [allowedChanges, isFine] of [
      ["nothing", false],
      ["forms", true],
      [undefined, false],
    ] as const) {
      const told: string[] = [];
      const pdf = loadPdf(await sign(makeForm(), signer, { field: "seller", allowedChanges }), {
        onError: ({ message }) => told.push(message),
      });

      await saveSignedPdf(pdf, {
        size: 10,
        entries: { Type: PdfName.of("DocTimeStamp"), SubFilter: PdfName.of("ETSI.RFC3161") },
        sign: () => Promise.resolve(new Uint8Array(1)),
      });
      fillForm(pdf, { name: "Mali" });

      const checks = await checkSignatures(savePdf(pdf));

      expect(checks.map(({ laterChanges }) => laterChanges.length)).toEqual([2, 1]);
      expect(checks.map(({ problems }) => problems.includes("later-changes"))).toEqual([
        !isFine,
        !isFine,
      ]);
      expect(checks[1].allowedChanges).toBeUndefined();
      expect(told).toHaveLength(isFine ? 0 : 1);
    }
  });

  it("are never fine in the form itself", async () => {
    const field = (pdf: PdfDocument, name: string): PdfDict => getField(pdf, name)?.dict as PdfDict;
    const addField = (pdf: PdfDocument, entries: ConstructorParameters<typeof PdfDict>[0]) =>
      pdf.catalog
        .dict("AcroForm")
        ?.array("Fields")
        ?.push(pdf.objects.add(new PdfDict(entries)));
    const widget = (pdf: PdfDocument) => ({
      ...{ Type: PdfName.of("Annot"), Subtype: PdfName.of("Widget"), Rect: [0, 0, 200, 200] },
      AP: new PdfDict({ N: stampOf(pdf, "Pay 900").ref }),
    });
    const cases: [string[], (pdf: PdfDocument) => unknown][] = [
      // They have to be signed
      [
        ["other AcroForm", "page 0"],
        pdf => addSignatureField(pdf, { name: "new", page: pdf.pages[0] }),
      ],
      [
        ["other AcroForm", "page 0"],
        pdf => addTextField(pdf, { name: "new", page: pdf.pages[0], ...place }),
      ],
      [["other AcroForm", "page 0"], pdf => removeField(pdf, getTextField(pdf, "name"))],
      [["other AcroForm"], pdf => field(pdf, "name").set("Rect", [0, 0, 200, 200])],
      [
        ["other AcroForm"],
        pdf => pdf.catalog.dict("AcroForm")?.set("XFA", new PdfString(new Uint8Array(1))),
      ],
      // What it says can be changed as well as what it looks like
      [
        ["other AcroForm", "other Perms"],
        pdf => field(pdf, "seller").dict("V")?.set("Reason", PdfString.ofText("No")),
      ],
      [
        ["other AcroForm"],
        pdf => field(pdf, "seller").set("AP", new PdfDict(widget(pdf)).raw("AP")),
      ],
      // Only look as if they were signatures
      [
        ["other AcroForm"],
        pdf =>
          addField(pdf, {
            ...{ T: PdfString.ofText("new"), FT: PdfName.of("Tx") },
            V: new PdfDict({ Contents: PdfString.ofText("Pay 900") }),
          }),
      ],
      [
        ["other AcroForm"],
        pdf =>
          addField(pdf, {
            T: PdfString.ofText("new"),
            Kids: [
              new PdfDict({
                ...{ T: PdfString.ofText("signature"), FT: PdfName.of("Sig") },
                V: new PdfDict({ Contents: PdfString.ofText("") }),
              }),
              new PdfDict(widget(pdf)),
            ],
          }),
      ],
      // Looks like a field, but is none
      [
        ["page 0"],
        pdf => pdf.pages[0].dict.array("Annots")?.push(pdf.objects.add(new PdfDict(widget(pdf)))),
      ],
    ];

    for (const [expected, change] of cases) {
      const { list, isIntact } = await changed(change, { allowedChanges: "comments" });

      expect(list).toEqual(expected);
      expect(isIntact).toBe(false);
    }
  });

  it("are fine if the signature allows them", async () => {
    const changes: [AllowedChanges[], (pdf: PdfDocument) => unknown][] = [
      [["nothing", "forms", "comments"], pdf => updateInfo(pdf, { title: "Another title" })],
      [["forms", "comments"], pdf => fillForm(pdf, { name: "Mali" })],
      [["comments"], pdf => addNote(pdf.pages[0], { x: 0, y: 0, contents: "New" })],
      [[], pdf => drawText(pdf.pages[0], { text: "not", x: 60, y: 80 })],
    ];

    for (const [allowed, change] of changes) {
      for (const allowedChanges of ["nothing", "forms", "comments"] as const) {
        const check = await changed(change, { allowedChanges });

        expect(check.allowedChanges).toBe(allowedChanges);
        expect(check.isIntact).toBe(allowed.includes(allowedChanges));
      }
    }

    // Kradat itself refuses to sign what allows nothing, but only if the catalog says so as well
    const told: string[] = [];
    const document = makeForm(OBJECTS, { onError: ({ message }) => told.push(message) });
    const params = new PdfDict({ P: 1 });
    const reference = new PdfDict({
      TransformMethod: PdfName.of("DocMDP"),
      TransformParams: params,
    });

    await saveSignedPdf(
      document,
      {
        size: 10,
        entries: { Reference: [reference] },
        sign: () => Promise.resolve(new Uint8Array(1)),
      },
      { field: "seller" },
    );
    await signAs(document, "buyer");
    expect(told).toEqual([
      'The signature "seller" does not allow these changes: the signature "buyer". Make these changes before the document is signed',
    ]);

    const [first] = await checkSignatures(savePdf(document));

    expect(first.laterChanges).toEqual([{ type: "signature", field: "buyer" }]);
    expect(first.problems).toContain("later-changes");
    // Another signature needs a document that others may sign
    expect((await changed(pdf => signAs(pdf, "buyer"), { allowedChanges: "forms" })).isIntact).toBe(
      true,
    );
  });

  it("are not fine in fields that a signature locks", async () => {
    const locked =
      (action: string, ...names: string[]) =>
      (): Scenario => {
        const document = makeForm();

        getSignatureField(document, "seller").dict.set(
          "Lock",
          new PdfDict({
            Action: PdfName.of(action),
            Fields: names.map(name => PdfString.ofText(name)),
          }),
        );

        return { document, allowedChanges: "forms" };
      };
    const fill = async (scenario: () => Scenario): Promise<boolean[]> => {
      const city = await changed(pdf => fillForm(pdf, { "address.city": "Bangkok" }), scenario());
      const name = await changed(pdf => fillForm(pdf, { name: "Mali" }), scenario());

      return [city.isIntact, name.isIntact];
    };

    expect(await fill(locked("Include", "address"))).toEqual([false, true]);
    expect(await fill(locked("Exclude", "address"))).toEqual([true, false]);
    expect(await fill(locked("All"))).toEqual([false, false]);
    expect(
      (await changed(pdf => signAs(pdf, "buyer"), locked("Include", "buyer")())).isIntact,
    ).toBe(false);
  });

  it("are not what other programs do while they sign", async () => {
    // Acrobat: fields that are locked can no longer be filled in, and new ones can have fonts
    const acrobat = await changed(async pdf => {
      const form = pdf.catalog.dict("AcroForm");
      const fonts = form?.dict("DR")?.dict("Font");

      updateField(getTextField(pdf, "name"), { readOnly: true });
      fonts?.set("New", fonts.raw(fonts.keys()[0]));
      form?.set("NeedAppearances", true);
      await signAs(pdf, "buyer");
    });
    // iText: a mark in the page tree, and a drawing whose name it takes again
    const document = makeForm();
    const draw = (pdf: PdfDocument, text: string) =>
      pdf.catalog
        .dict("AcroForm")
        ?.dict("DR")
        ?.set("XObject", new PdfDict({ FRM: stampOf(pdf, text).ref }));

    draw(document, "First");

    const itext = await changed(
      async pdf => {
        objectOf(pdf, pdf.objects.ref(2)).set("ITXT", PdfString.ofText("5.0.0"));
        draw(pdf, "Second");
        await signAs(pdf, "buyer");
      },
      { document },
    );

    // A field could show that drawing, if it does not have its own
    const without = makeForm();

    getTextField(without, "name").dict.dict("AP")?.stream("N")?.dict.delete("Resources");
    draw(without, "First");

    const { list } = await changed(pdf => draw(pdf, "Second"), { document: without });

    expect(list).toEqual(["other AcroForm"]);
    expect(acrobat.list).toEqual(["signature buyer"]);
    expect(itext.list).toEqual(["signature buyer"]);
  });

  it("are what they are without tags in a document with tags", async () => {
    const make = (): PdfDocument => {
      const pdf = createPdf({ tagged: true });
      const page = addPage(pdf);

      drawText(page, { text: "Pay 100", x: 20, y: 20 });
      addTextField(pdf, { name: "name", page, ...place });
      addSignatureField(pdf, { name: "seller", page }, place);

      return pdf;
    };
    const cases: [string[], (pdf: PdfDocument) => unknown][] = [
      [["field name"], pdf => fillForm(pdf, { name: "Mali" })],
      [["comment 0"], pdf => addNote(pdf.pages[0], { x: 9, y: 9, contents: "Hi" })],
      [["signature buyer"], pdf => signAs(pdf, "buyer")],
      [
        ["other StructTreeRoot", "page 0"],
        pdf => drawText(pdf.pages[0], { text: "0", x: 60, y: 20 }),
      ],
    ];

    for (const [expected, change] of cases) {
      const { list } = await changed(change, { document: make() });

      expect(list).toEqual(expected);
    }
  });

  // The missing tag was a change of what is read aloud, so no signature allowed this
  it("are not the tags of comments that were removed", async () => {
    const make = (): PdfDocument => {
      const pdf = createPdf({ tagged: true });
      const page = addPage(pdf);

      drawText(page, { text: "Pay 100", x: 20, y: 20 });
      addNote(page, { x: 9, y: 9, contents: "First" });
      drawText(page, { text: "Pay 200", x: 20, y: 60 });
      addNote(page, { x: 9, y: 50, contents: "Second" });
      addSignatureField(pdf, { name: "seller", page }, place);

      // Some programs give names to tags. The missing one of a comment was a change that no signature allows
      const root = pdf.catalog.dict("StructTreeRoot")!;

      root.set(
        "IDTree",
        new PdfDict({
          Names: tags(pdf).flatMap((tag, i) => [
            PdfString.ofText(`id${i}`),
            pdf.objects.refOf(tag)!,
          ]),
        }),
      );

      return pdf;
    };
    const tags = (pdf: PdfDocument): PdfDict[] => {
      const root = pdf.catalog.dict("StructTreeRoot")!;

      return (root.dict("K") ?? (deref(root.array("K")![0]) as PdfDict))
        .array("K")!
        .map(kid => deref(kid) as PdfDict);
    };
    const removeNote = ({ pages: [page] }: PdfDocument, i: number): void =>
      removeAnnotation(page, getAnnotations(page)[i]);
    const cases: [string[], (pdf: PdfDocument) => unknown][] = [
      [["comment 0"], pdf => removeNote(pdf, 0)],
      [
        ["comment 0"],
        pdf => {
          removeNote(pdf, 1);
          removeNote(pdf, 0);
          addNote(pdf.pages[0], { x: 9, y: 90, contents: "Third" });
        },
      ],
      // Another tag as well
      [
        ["comment 0", "other StructTreeRoot"],
        pdf => {
          const parent = tags(pdf)[0].dict("P")!;

          removeNote(pdf, 0);
          parent.set("K", parent.array("K")!.slice(1));
        },
      ],
      // The headers of a table are found by their names
      [
        ["other StructTreeRoot"],
        pdf =>
          pdf.catalog
            .dict("StructTreeRoot")!
            .dict("IDTree")!
            .array("Names")!
            .push(PdfString.ofText("x"), pdf.objects.refOf(tags(pdf)[0])!),
      ],
      // The comment is still there, and nobody hears it
      [
        ["other StructTreeRoot"],
        pdf => {
          const parent = tags(pdf)[0].dict("P")!;

          parent.set(
            "K",
            parent.array("K")!.filter(kid => (deref(kid) as PdfDict).name("S") !== "Annot"),
          );
        },
      ],
    ];

    expect(tags(make()).map(tag => tag.name("S"))).toContain("Annot");

    for (const [expected, change] of cases) {
      const { list, isIntact } = await changed(change, {
        document: make(),
        allowedChanges: "comments",
      });

      expect(list).toEqual(expected);
      expect(isIntact).toBe(expected.length === 1 && expected[0] === "comment 0");
    }
  });

  it("are not new tags for a signature, but other tags are", async () => {
    const element = (pdf: PdfDocument, num: number): PdfDict => objectOf(pdf, pdf.objects.ref(num));
    /** As Acrobat does it, with a new tree for the numbers */
    const tag = (
      pdf: PdfDocument,
      entries: ConstructorParameters<typeof PdfDict>[0] = {},
    ): void => {
      const document = element(pdf, 11);
      const reference = new PdfDict({
        Type: PdfName.of("OBJR"),
        Obj: pdf.objects.refOf(getSignatureField(pdf, "buyer").dict),
      });
      const form = pdf.objects.add(
        new PdfDict({ S: PdfName.of("Form"), P: pdf.objects.ref(11), K: reference, ...entries }),
      );

      document.set("K", [...(document.array("K") ?? []), form]);
      element(pdf, 10)
        .set("ParentTreeNextKey", 2)
        .set(
          "ParentTree",
          pdf.objects.add(new PdfDict({ Nums: [0, [pdf.objects.ref(12)], 1, form] })),
        );
    };
    const cases: [string[], (pdf: PdfDocument) => void][] = [
      [[], pdf => tag(pdf)],
      [["other StructTreeRoot"], pdf => tag(pdf, { ActualText: PdfString.ofText("Pay 900") })],
      // Content of the page
      [["other StructTreeRoot"], pdf => tag(pdf, { K: 0 })],
      [["other StructTreeRoot"], pdf => element(pdf, 12).set("Alt", PdfString.ofText("Pay 900"))],
      [["other StructTreeRoot"], pdf => element(pdf, 11).set("K", [])],
      [
        ["other StructTreeRoot"],
        pdf => element(pdf, 10).set("ParentTree", new PdfDict({ Nums: [] })),
      ],
      [["other StructTreeRoot"], pdf => pdf.catalog.set("StructTreeRoot", undefined)],
    ];

    for (const [expected, change] of cases) {
      const { list } = await changed(async pdf => {
        change(pdf);
        await signAs(pdf, "buyer");
      });

      expect(list).toEqual([...expected, "signature buyer"]);
    }
  });

  it("are found in fields that the form does not list", async () => {
    const unlisted = (): PdfDocument => {
      const pdf = makeForm();
      const form = pdf.catalog.dict("AcroForm");

      // Only `seller` stays
      form?.set("Fields", (form.array("Fields") ?? []).slice(2, 3));

      return loadPdf(savePdf(pdf));
    };
    const filled = await changed(pdf => fillForm(pdf, { name: "Mali" }), { document: unlisted() });
    const signed = await changed(pdf => signAs(pdf, "buyer"), { document: unlisted() });

    expect(filled.list).toEqual(["field name"]);
    expect(signed.list).toEqual(["signature buyer"]);
  });

  // Each level doubled the work, so that a small file kept a server busy for years
  it("can use each other many times", async () => {
    /** Of two that are the same, each has two that are the same, and so on */
    const nest = (
      pdf: PdfDocument,
      key: string,
      last: PdfDict,
      entries: Record<string, PdfValue>,
    ): PdfRef => {
      let ref = pdf.objects.add(last);

      for (let i = 0; i < 28; i++) {
        ref = pdf.objects.add(new PdfDict({ ...entries, [key]: [ref, ref] }));
      }

      return ref;
    };
    const tagged = await changed(pdf => {
      const document = objectOf(pdf, pdf.objects.ref(11));
      const [note] = getAnnotations(pdf.pages[0]);
      const reference = new PdfDict({
        Type: PdfName.of("OBJR"),
        Obj: pdf.objects.refOf(note.dict),
      });

      document.set("K", [
        ...(document.array("K") ?? []),
        nest(pdf, "K", reference, { S: PdfName.of("Annot") }),
      ]);
    });
    const signed = await changed(pdf => {
      const field = new PdfDict({
        T: PdfString.ofText("x"),
        FT: PdfName.of("Sig"),
        V: new PdfDict({ Type: PdfName.of("Sig"), ByteRange: [0, 1, 2, 3] }),
      });
      const form = pdf.catalog.dict("AcroForm");

      form?.set("Fields", [
        ...(form.array("Fields") ?? []),
        nest(pdf, "Kids", field, { T: PdfString.ofText("x") }),
      ]);
    });

    expect(tagged.list).toEqual([]);
    // A field that is in several others is nothing that programs make
    expect(signed.list).toContain("other AcroForm");
  });

  it("can be anything if the file is damaged", async () => {
    const file = await sign(makeForm(), signer, { field: "seller" });
    const pdf = loadPdf(file);

    updateInfo(pdf, { title: "Another title" });

    const text = textOf(savePdf(pdf));
    // Every program has its own way to find the objects now
    const damaged = bytesOf(
      text.slice(0, file.length) +
        text.slice(file.length).replace(/startxref\s+\d+/, "startxref 7"),
    );
    const [{ laterChanges, problems }] = await checkSignatures(damaged);

    expect(laterChanges).toEqual([{ type: "other" }, { type: "info" }]);
    expect(problems).toEqual(["later-changes"]);
  });
});
