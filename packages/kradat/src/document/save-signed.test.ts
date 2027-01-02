import { bytesOf, makePdf, ONE_PAGE, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addSignatureField, addTextField } from "../forms/add-field";
import { fillForm } from "../forms/fill-form";
import { flattenForm } from "../forms/flatten-form";
import { getFields, getSignatureField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import type { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { loadPdf } from "./load";
import { addPage, removePage } from "./pages";
import { protectPdf } from "./protect";
import { savePdf } from "./save";
import { saveSignedPdf, type SaveSignedPdfOptions, type SignatureParts } from "./save-signed";
import { updateInfo } from "./update-info";

const ENTRIES = {
  Filter: PdfName.of("Adobe.PPKLite"),
  SubFilter: PdfName.of("adbe.pkcs7.detached"),
};

/** Sign with something that shows which bytes were signed. */
async function sign(
  pdf: PdfDocument,
  {
    entries = ENTRIES,
    size = 100,
    ...options
  }: Partial<SignatureParts> & SaveSignedPdfOptions = {},
): Promise<Record<"file" | "data", Uint8Array<ArrayBuffer>>> {
  let data = new Uint8Array(0);
  const file = await saveSignedPdf(
    pdf,
    {
      entries,
      size,
      sign: async bytes => {
        data = bytes;

        return bytesOf("signature");
      },
    },
    options,
  );

  return { file, data };
}

const load = (more: Record<string, string> = {}): PdfDocument =>
  loadPdf(makePdf({ objects: { ...ONE_PAGE, ...more } }));

/** What `/ByteRange` of a signature covers, and what is in between */
function covered(file: Uint8Array, name = "Signature1"): { data: Uint8Array; gap: string } {
  const range = getSignatureField(loadPdf(file), name).signature?.array("ByteRange") as number[];
  const [, end, start, length] = range;

  return {
    data: new Uint8Array([...file.subarray(0, end), ...file.subarray(start, start + length)]),
    gap: textOf(file.subarray(end, start)),
  };
}

const failure = (promise: Promise<unknown>): Promise<PdfError> =>
  promise.then(
    () => {
      throw new Error("It worked");
    },
    error => error as PdfError,
  );

describe("saveSigned", () => {
  it("signs all bytes but those of the signature", async () => {
    const pdf = createPdf();

    addPage(pdf);

    const { file, data } = await sign(pdf);
    const { data: signed, gap } = covered(file);
    const hex = Buffer.from("signature").toString("hex");

    expect(signed).toEqual(data);
    expect(gap).toBe(`<${hex.padEnd(200, "0")}>`);
    expect(data.length + gap.length).toBe(file.length);

    const [field] = getFields(loadPdf(file));

    expect(field.type).toBe("signature");
    expect(loadPdf(file).isSigned).toBe(true);
  });

  it("writes the file as savePdf() does", async () => {
    const original = makePdf({ objects: { ...ONE_PAGE, 9: "(Not used anymore)" } });
    const isKept = async (options?: SaveSignedPdfOptions): Promise<boolean> => {
      const { file } = await sign(loadPdf(original), options);

      return textOf(file).startsWith(textOf(original));
    };

    expect(await isKept()).toBe(false);
    expect(await isKept({ incremental: false })).toBe(false);
    expect(await isKept({ incremental: true })).toBe(true);

    const [packed, plain] = [
      (await sign(loadPdf(original))).file,
      (await sign(loadPdf(original), { objectStreams: false })).file,
    ];

    expect(textOf(packed)).toContain("/ObjStm");
    expect(textOf(plain)).not.toContain("/ObjStm");
    expect(textOf(plain)).not.toContain("Not used anymore");

    // Whoever has signed already needs the file as it is
    const signed = loadPdf(plain);
    const { file } = await sign(signed);

    expect(file.subarray(0, plain.length)).toEqual(plain);
    expect((await failure(sign(signed, { incremental: false }))).message).toBe(
      "The document already has signatures, and a new file would make them invalid. Sign it without `incremental: false`",
    );
    expect((await failure(sign(createPdf(), { incremental: true }))).message).toContain(
      "without pages",
    );
  });

  // The file was written without them, and the next version had them again
  it("does not bring back what was removed", async () => {
    const removed = "BT (Removed) Tj ET";
    const warnings: string[] = [];
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          2: "<</Type/Pages/Kids[3 0 R 8 0 R]/Count 2>>",
          8: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 90 90]/Contents 9 0 R>>",
          9: `<</Length ${removed.length}>>stream\n${removed}\nendstream`,
        },
      }),
      { onWarning: ({ message }) => warnings.push(message) },
    );
    const [first, second] = pdf.pages;

    // It was read, so it is one of the objects of the document
    extractText(second);
    removePage(pdf, second);
    addTextField(pdf, { name: "name", page: first, x: 0, y: 0, width: 80, height: 30 });
    fillForm(pdf, { name: "Before" });
    fillForm(pdf, { name: "Mali" });

    const { file } = await sign(pdf, { allowedChanges: "forms" });

    fillForm(pdf, { name: "Somchai" });

    const later = (await sign(pdf)).file;

    expect(textOf(file)).not.toContain("Removed");
    expect(textOf(later).slice(file.length)).not.toContain("Removed");
    expect(textOf(later).slice(file.length)).not.toContain("(Before)");
    expect(warnings).toEqual([]);

    // But whoever has the page can still draw it
    drawPage(first, { page: second, x: 0, y: 0 });
    expect(textOf(savePdf(pdf, { incremental: false, objectStreams: false }))).toContain("Removed");
  });

  it("goes on from the signed file", async () => {
    const pdf = load();
    const { file: first, data } = await sign(pdf);

    expect(savePdf(pdf)).toEqual(first);

    updateInfo(pdf, { title: "Later" });

    const later = savePdf(pdf);

    expect(later.subarray(0, first.length)).toEqual(first);
    expect(loadPdf(later).info.title).toBe("Later");

    const { file: second } = await sign(pdf);

    expect(second.subarray(0, first.length)).toEqual(first);
    expect(covered(second, "Signature1").data).toEqual(data);
    expect(getSignatureField(loadPdf(second), "Signature2").signature?.name("SubFilter")).toBe(
      "adbe.pkcs7.detached",
    );
  });

  it("keeps the ID of a new document", async () => {
    const idOf = (file: Uint8Array): string =>
      (loadPdf(file).context.objects.trailer.array("ID")?.[0] as PdfString).text;
    const pdf = createPdf();

    addPage(pdf);

    const { file } = await sign(pdf);

    updateInfo(pdf, { title: "Later" });

    expect(idOf(savePdf(pdf))).toBe(idOf(file));
  });

  // Images and drawings are objects before anything shows them. They became changes behind the
  // signature
  it("adds nothing behind the signature that is not used", async () => {
    const pdf = createPdf();

    addPage(pdf);
    drawText(createStamp(pdf, { width: 10, height: 10 }), { text: "Not used", x: 0, y: 5 });

    const { file } = await sign(pdf);

    expect(savePdf(pdf)).toEqual(file);
  });

  it("works in protected documents", async () => {
    const original = load();

    protectPdf(original, { userPassword: "secret" });

    for (const pdf of [original, loadPdf(savePdf(original), { password: "secret" })]) {
      const { file, data } = await sign(pdf, {
        entries: { ...ENTRIES, Reason: PdfString.ofText("Agreed") },
      });

      updateInfo(pdf, { title: "Later" });

      const later = loadPdf(savePdf(pdf), { password: "secret" });
      const signature = getSignatureField(later, "Signature1").signature;
      const [, end, start] = signature?.array("ByteRange") as number[];

      expect(savePdf(pdf).subarray(0, file.length)).toEqual(file);
      expect(file.subarray(0, end)).toEqual(data.subarray(0, end));
      expect(file.subarray(start)).toEqual(data.subarray(end));
      expect(textOf(file)).not.toContain("Agreed");
      expect(signature?.text("Reason")).toBe("Agreed");
      expect(textOf(signature?.string("Contents")?.bytes.subarray(0, 9) as Uint8Array)).toBe(
        "signature",
      );
      expect(later.info.title).toBe("Later");
    }
  });

  it("signs a field that is there, or adds one with a name", async () => {
    const pdf = load();
    const field = addSignatureField(
      pdf,
      { name: "buyer", page: pdf.pages[0] },
      { x: 10, y: 20, width: 80, height: 30 },
    );

    await sign(pdf, { field: "buyer" });

    const { file } = await sign(pdf, { field: "seller" });
    const signed = loadPdf(file);

    expect(field.isSigned).toBe(true);
    expect(field.signature).toBeInstanceOf(PdfDict);
    expect(getFields(signed).map(({ name }) => name)).toEqual(["buyer", "seller"]);
    expect(getSignatureField(signed, "buyer").places[0].box.width).toBe(80);
    expect(getSignatureField(signed, "seller").places[0].box.width).toBe(0);
    expect(getSignatureField(signed, "seller").signature).toBeInstanceOf(PdfDict);
  });

  it("does not sign a field twice, nor other fields", async () => {
    const pdf = load();

    addTextField(pdf, { name: "text", page: pdf.pages[0], x: 0, y: 0, width: 80, height: 30 });
    await sign(pdf, { field: "once" });

    expect((await failure(sign(pdf, { field: "once" }))).message).toContain("already signed");
    expect((await failure(sign(pdf, { field: "text" }))).message).toContain("is a text");
    expect((await failure(sign(createPdf()))).message).toContain("without pages");
  });

  it("changes nothing if there is no signature in the end", async () => {
    const original = makePdf({ objects: ONE_PAGE });
    const pdf = loadPdf(original);
    const refused = saveSignedPdf(pdf, {
      entries: ENTRIES,
      size: 10,
      sign: () => Promise.reject(new Error("No card in the reader")),
    });

    expect((await failure(refused)).message).toBe("No card in the reader");

    const tooLarge = await failure(sign(pdf, { size: 8 }));

    expect(tooLarge.code).toBe("too-large");
    expect(tooLarge.message).toBe("The signature has 9 bytes, but there is only space for 8");
    expect(pdf.isSigned).toBe(false);
    expect(savePdf(pdf, { incremental: true })).toEqual(original);
    expect(pdf.context.objects.trailer.dict("Root")?.has("AcroForm")).toBe(false);
    expect(covered((await sign(pdf)).file).gap).toHaveLength(202);
  });

  it("keeps what is changed while it waits, for the next version", async () => {
    // New objects got numbers that the signed file has for its object streams
    const quiet = { onError: () => undefined };

    for (const pdf of [loadPdf(makePdf({ objects: ONE_PAGE }), quiet), createPdf(quiet)]) {
      addPage(pdf, { size: { width: 50, height: 50 } });

      const file = await saveSignedPdf(pdf, {
        entries: ENTRIES,
        size: 10,
        sign: async () => {
          drawText(addPage(pdf, { size: { width: 70, height: 70 } }), {
            text: "Later",
            x: 0,
            y: 9,
          });

          return bytesOf("signature");
        },
      });
      const { length } = loadPdf(file).pages;
      const later = savePdf(pdf);

      expect(later.subarray(0, file.length)).toEqual(file);
      expect(loadPdf(later).pages).toHaveLength(length + 1);
      expect(extractText(loadPdf(later).pages[length]).text).toBe("Later");
    }
  });

  it("makes one signature at a time", async () => {
    const pdf = load();
    let finish: (signature: Uint8Array) => void = () => undefined;
    const waiting = new Promise<Uint8Array>(resolve => {
      finish = resolve;
    });
    const first = saveSignedPdf(pdf, { entries: ENTRIES, size: 10, sign: () => waiting });

    expect((await failure(sign(pdf))).message).toContain("is being signed");
    expect(() => savePdf(pdf)).toThrow("is being signed");
    finish(bytesOf("signature"));
    await first;
    expect(getFields(loadPdf(savePdf(pdf)))).toHaveLength(1);
  });

  it("certifies documents", async () => {
    const pdf = load();
    const { file } = await sign(pdf, { allowedChanges: "forms" });
    const [reference] = getSignatureField(loadPdf(file), "Signature1").signature?.array(
      "Reference",
    ) as PdfDict[];

    expect(reference.name("TransformMethod")).toBe("DocMDP");
    expect(reference.dict("TransformParams")?.number("P")).toBe(2);
    expect(loadPdf(file).catalog.dict("Perms")?.dict("DocMDP")?.array("Reference")).toBeDefined();

    // The first signature allows more of them
    await sign(pdf);

    const again = await failure(sign(pdf, { allowedChanges: "forms" }));

    expect(again.message).toContain("Only the first signature");
  });

  it("does not break a certification that allows no changes", async () => {
    const pdf = loadPdf((await sign(load(), { allowedChanges: "nothing" })).file);

    expect((await failure(sign(pdf))).message).toContain("does not allow changes");
    await sign(pdf, {
      entries: { Type: PdfName.of("DocTimeStamp"), SubFilter: PdfName.of("ETSI.RFC3161") },
    });
    expect(getFields(pdf)).toHaveLength(2);
  });

  // The catalog still named the signature. So nobody could sign the document again, and the new file still had it
  it("does not certify the document anymore without its field", async () => {
    const ways: Record<string, (pdf: PdfDocument) => void> = {
      "removeField()": pdf => removeField(pdf, getSignatureField(pdf, "seller")),
      "flattenForm()": flattenForm,
      "removePage()": pdf => {
        addPage(pdf);
        removePage(pdf, pdf.pages[0]);
      },
    };

    for (const [name, remove] of Object.entries(ways)) {
      const { file: signed } = await sign(load(), { field: "seller", allowedChanges: "nothing" });
      const pdf = loadPdf(signed, { onWarning() {} });

      remove(pdf);

      const file = savePdf(pdf, { incremental: false, objectStreams: false });
      const loaded = loadPdf(file);

      expect(loaded.isSigned).toBe(false);
      expect([name, loaded.catalog.has("Perms"), textOf(file).includes("ByteRange")]).toEqual([
        name,
        false,
        false,
      ]);
      await sign(loaded, { allowedChanges: "forms" });
      expect(loaded.isSigned).toBe(true);
    }
  });

  it("does not mind if another program left the certification without its field", async () => {
    const { file: signed } = await sign(load(), { field: "seller", allowedChanges: "nothing" });
    const pdf = loadPdf(signed, { onWarning() {} });
    const signature = pdf.catalog.dict("Perms")?.raw("DocMDP");

    removeField(pdf, getSignatureField(pdf, "seller"));
    pdf.catalog.set("Perms", new PdfDict({ DocMDP: signature }));
    await sign(pdf);
    expect(pdf.isSigned).toBe(true);
  });

  it("says which fields it locks", async () => {
    const pdf = load({
      1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[8 0 R]>>>>",
      8: "<</FT/Sig/T(s)/Lock<</Type/SigFieldLock/Action/Include/Fields[(price)]>>>>",
    });
    const { file } = await sign(pdf, { field: "s" });
    const [reference] = getSignatureField(loadPdf(file), "s").signature?.array(
      "Reference",
    ) as PdfDict[];
    const params = reference.dict("TransformParams");

    expect(reference.name("TransformMethod")).toBe("FieldMDP");
    expect(reference.dict("Data")?.name("Type")).toBe("Catalog");
    expect(params?.name("Action")).toBe("Include");
    expect((params?.array("Fields")?.[0] as PdfString).text).toBe("price");
  });

  it("does not sign what would break other signatures", async () => {
    const { file } = await sign(load());
    const changed = loadPdf(file);

    protectPdf(changed, { userPassword: "secret" });
    expect((await failure(sign(changed))).message).toContain("would make its signatures invalid");
  });

  // Nobody heard that viewers show the signature as broken after that
  it("is not valid anymore if all of the file is written anew", async () => {
    const told: string[] = [];
    const { file } = await sign(load());
    const pdf = loadPdf(file, { onWarning: ({ message }) => told.push(message) });

    savePdf(pdf);
    expect(told).toEqual([]);
    savePdf(pdf, { incremental: false });
    expect(told).toEqual([
      "The signatures of the document are no longer valid, because the whole document is saved as a new file",
    ]);
  });

  // Positions are counted from the header, and by some viewers from the start
  it("writes a file anew that has something in front of it", async () => {
    const junk = makePdf({ objects: ONE_PAGE, junk: "junk\n" });
    const { file, data } = await sign(loadPdf(junk));

    expect(textOf(file.subarray(0, 5))).toBe("%PDF-");
    expect(covered(file).data).toEqual(data);

    // Not possible if it is signed already. The room for the first signature was filled again
    const signed = await sign(load(), { size: 10 });
    const mail = new Uint8Array([...bytesOf("junk\n".repeat(200)), ...signed.file]);
    const second = await sign(loadPdf(mail));

    expect(second.file.subarray(0, mail.length)).toEqual(mail);
    expect(covered(second.file, "Signature2").data).toEqual(second.data);
  });
});
