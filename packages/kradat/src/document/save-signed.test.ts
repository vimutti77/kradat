import { bytesOf, makePdf, ONE_PAGE, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import { readText } from "../text/read-text";
import { PdfDocument } from "./document";
import type { SignatureOptions } from "./save-signed";

const ENTRIES = {
  Filter: PdfName.of("Adobe.PPKLite"),
  SubFilter: PdfName.of("adbe.pkcs7.detached"),
};

/** Sign with something that shows which bytes were signed. */
async function sign(
  pdf: PdfDocument,
  options: Partial<SignatureOptions> = {},
): Promise<Record<"file" | "data", Uint8Array<ArrayBuffer>>> {
  let data = new Uint8Array(0);
  const file = await pdf.saveSigned({ entries: ENTRIES, size: 100, ...options }, async bytes => {
    data = bytes;

    return bytesOf("signature");
  });

  return { file, data };
}

const load = (more: Record<string, string> = {}): PdfDocument =>
  PdfDocument.load(makePdf({ objects: { ...ONE_PAGE, ...more } }));

/** What `/ByteRange` of a signature covers, and what is in between */
function covered(file: Uint8Array, name = "Signature1"): { data: Uint8Array; gap: string } {
  const range = PdfDocument.load(file)
    .form.signatureField(name)
    .signature?.array("ByteRange") as number[];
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
    const pdf = PdfDocument.create();

    pdf.addPage();

    const { file, data } = await sign(pdf);
    const { data: signed, gap } = covered(file);
    const hex = Buffer.from("signature").toString("hex");

    expect(signed).toEqual(data);
    expect(gap).toBe(`<${hex.padEnd(200, "0")}>`);
    expect(data.length + gap.length).toBe(file.length);

    const [field] = PdfDocument.load(file).form;

    expect(field.type).toBe("signature");
    expect(PdfDocument.load(file).isSigned).toBe(true);
  });

  it("leaves the file that it signs as it was", async () => {
    const original = makePdf({ objects: ONE_PAGE });
    const { file } = await sign(PdfDocument.load(original));

    expect(file.subarray(0, original.length)).toEqual(original);
  });

  it("goes on from the signed file", async () => {
    const pdf = load();
    const { file: first, data } = await sign(pdf);

    expect(pdf.save()).toEqual(first);

    pdf.info.title = "Later";

    const later = pdf.save();

    expect(later.subarray(0, first.length)).toEqual(first);
    expect(PdfDocument.load(later).info.title).toBe("Later");

    const { file: second } = await sign(pdf);

    expect(second.subarray(0, first.length)).toEqual(first);
    expect(covered(second, "Signature1").data).toEqual(data);
    expect(
      PdfDocument.load(second).form.signatureField("Signature2").signature?.name("SubFilter"),
    ).toBe("adbe.pkcs7.detached");
  });

  it("keeps the ID of a new document", async () => {
    const idOf = (file: Uint8Array): string =>
      (PdfDocument.load(file).context.objects.trailer.array("ID")?.[0] as PdfString).text;
    const pdf = PdfDocument.create();

    pdf.addPage();

    const { file } = await sign(pdf);

    pdf.info.title = "Later";

    expect(idOf(pdf.save())).toBe(idOf(file));
  });

  // Images and drawings are objects before anything shows them. They became changes behind the
  // signature
  it("adds nothing behind the signature that is not used", async () => {
    const pdf = PdfDocument.create();

    pdf.addPage();
    pdf.createStamp({ width: 10, height: 10 }).drawText("Not used", { x: 0, y: 5 });

    const { file } = await sign(pdf);

    expect(pdf.save()).toEqual(file);
  });

  it("works in protected documents", async () => {
    const original = load();

    original.protect({ userPassword: "secret" });

    for (const pdf of [original, PdfDocument.load(original.save(), { password: "secret" })]) {
      const { file, data } = await sign(pdf, {
        entries: { ...ENTRIES, Reason: PdfString.ofText("Agreed") },
      });

      pdf.info.title = "Later";

      const later = PdfDocument.load(pdf.save(), { password: "secret" });
      const signature = later.form.signatureField("Signature1").signature;
      const [, end, start] = signature?.array("ByteRange") as number[];

      expect(pdf.save().subarray(0, file.length)).toEqual(file);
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
    const field = pdf.form.addSignatureField("buyer", {
      ...{ page: pdf.pages[0], x: 10, y: 20, width: 80, height: 30 },
    });

    await sign(pdf, { field: "buyer" });

    const { file } = await sign(pdf, { field: "seller" });
    const { form } = PdfDocument.load(file);

    expect(field.signature).toBeInstanceOf(PdfDict);
    expect([...form].map(({ name }) => name)).toEqual(["buyer", "seller"]);
    expect(form.signatureField("buyer").places[0].box.width).toBe(80);
    expect(form.signatureField("seller").places[0].box.width).toBe(0);
    expect(form.signatureField("seller").signature).toBeInstanceOf(PdfDict);
  });

  it("does not sign a field twice, nor other fields", async () => {
    const pdf = load();

    pdf.form.addTextField("text", { page: pdf.pages[0], x: 0, y: 0, width: 80, height: 30 });
    await sign(pdf, { field: "once" });

    expect((await failure(sign(pdf, { field: "once" }))).message).toContain("signed already");
    expect((await failure(sign(pdf, { field: "text" }))).message).toContain("is a text");
    expect((await failure(sign(PdfDocument.create()))).message).toContain("without pages");
  });

  it("changes nothing if there is no signature in the end", async () => {
    const original = makePdf({ objects: ONE_PAGE });
    const pdf = PdfDocument.load(original);
    const refused = pdf.saveSigned({ entries: ENTRIES, size: 10 }, () =>
      Promise.reject(new Error("No card in the reader")),
    );

    expect((await failure(refused)).message).toBe("No card in the reader");

    const tooLarge = await failure(sign(pdf, { size: 8 }));

    expect(tooLarge.code).toBe("too-large");
    expect(tooLarge.message).toBe("The signature has 9 bytes, but there is only room for 8");
    expect(pdf.isSigned).toBe(false);
    expect(pdf.save({ incremental: true })).toEqual(original);
    expect(pdf.context.objects.trailer.dict("Root")?.has("AcroForm")).toBe(false);
    expect(covered((await sign(pdf)).file).gap).toHaveLength(202);
  });

  it("keeps what is changed while it waits, for the next version", async () => {
    // New objects got numbers that the signed file has for its object streams
    for (const pdf of [load(), PdfDocument.create()]) {
      pdf.addPage({ size: { width: 50, height: 50 } });

      const file = await pdf.saveSigned({ entries: ENTRIES, size: 10 }, async () => {
        pdf.addPage({ size: { width: 70, height: 70 } }).drawText("Later", { x: 0, y: 9 });

        return bytesOf("signature");
      });
      const { length } = PdfDocument.load(file).pages;
      const later = pdf.save();

      expect(later.subarray(0, file.length)).toEqual(file);
      expect(PdfDocument.load(later).pages).toHaveLength(length + 1);
      expect(readText(PdfDocument.load(later).pages[length]).text).toBe("Later");
    }
  });

  it("makes one signature at a time", async () => {
    const pdf = load();
    let finish: (signature: Uint8Array) => void = () => undefined;
    const waiting = new Promise<Uint8Array>(resolve => {
      finish = resolve;
    });
    const first = pdf.saveSigned({ entries: ENTRIES, size: 10 }, () => waiting);

    expect((await failure(sign(pdf))).message).toContain("is being signed");
    expect(() => pdf.save()).toThrow("is being signed");
    finish(bytesOf("signature"));
    await first;
    expect([...PdfDocument.load(pdf.save()).form]).toHaveLength(1);
  });

  it("certifies documents", async () => {
    const pdf = load();
    const { file } = await sign(pdf, { allowedChanges: "forms" });
    const [reference] = PdfDocument.load(file)
      .form.signatureField("Signature1")
      .signature?.array("Reference") as PdfDict[];

    expect(reference.name("TransformMethod")).toBe("DocMDP");
    expect(reference.dict("TransformParams")?.number("P")).toBe(2);
    expect(textOf(file)).toMatch(/\/Perms<<\/DocMDP \d+ 0 R>>/);

    // The first signature allows more of them
    await sign(pdf);

    const again = await failure(sign(pdf, { allowedChanges: "forms" }));

    expect(again.message).toContain("Only the first signature");
  });

  it("does not break a certification that allows no changes", async () => {
    const pdf = PdfDocument.load((await sign(load(), { allowedChanges: "nothing" })).file);

    expect((await failure(sign(pdf))).message).toContain("does not allow changes");
    await sign(pdf, { entries: { ...ENTRIES, Type: PdfName.of("DocTimeStamp") } });
    expect([...pdf.form]).toHaveLength(2);
  });

  it("says which fields it locks", async () => {
    const pdf = load({
      1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[8 0 R]>>>>",
      8: "<</FT/Sig/T(s)/Lock<</Type/SigFieldLock/Action/Include/Fields[(price)]>>>>",
    });
    const { file } = await sign(pdf, { field: "s" });
    const [reference] = PdfDocument.load(file)
      .form.signatureField("s")
      .signature?.array("Reference") as PdfDict[];
    const params = reference.dict("TransformParams");

    expect(reference.name("TransformMethod")).toBe("FieldMDP");
    expect(reference.dict("Data")?.name("Type")).toBe("Catalog");
    expect(params?.name("Action")).toBe("Include");
    expect((params?.array("Fields")?.[0] as PdfString).text).toBe("price");
  });

  it("does not sign what would break other signatures", async () => {
    const { file } = await sign(load());
    const changed = PdfDocument.load(file);

    changed.protect({ userPassword: "secret" });
    expect((await failure(sign(changed))).message).toContain("would break the signatures");
  });

  // Positions are counted from the header, and by some viewers from the start
  it("writes a file anew that has something in front of it", async () => {
    const junk = makePdf({ objects: ONE_PAGE, junk: "junk\n" });
    const { file, data } = await sign(PdfDocument.load(junk));

    expect(textOf(file.subarray(0, 5))).toBe("%PDF-");
    expect(covered(file).data).toEqual(data);

    // Not possible if it is signed already. The room for the first signature was filled again
    const signed = await sign(load(), { size: 10 });
    const mail = new Uint8Array([...bytesOf("junk\n".repeat(200)), ...signed.file]);
    const second = await sign(PdfDocument.load(mail));

    expect(second.file.subarray(0, mail.length)).toEqual(mail);
    expect(covered(second.file, "Signature2").data).toEqual(second.data);
  });
});
