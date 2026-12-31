import { bytesOf, makePdf, ONE_PAGE, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addFileAnnotation } from "../annotations/add-comments";
import { drawText } from "../graphics/draw-text";
import { checkSignatures } from "../signatures/check-signatures";
import { PdfError } from "../syntax/errors";
import { type EncryptionAlgorithm, Security } from "../syntax/security";
import { PdfName, PdfString } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { addPagesFrom } from "./add-pages-from";
import { addAttachment, getAttachments, removeAttachment } from "./attachments";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import { extractPages, mergePdfs } from "./merge";
import { addPage } from "./pages";
import { protectPdf, unprotectPdf } from "./protect";
import { savePdf, type SavePdfOptions } from "./save";
import { saveSignedPdf } from "./save-signed";
import { updateInfo } from "./update-info";

const ID = Uint8Array.of(1, 2, 3, 4);

/** Two pages that everybody can read, and files that only those with the password can */
function makeLocked(
  {
    algorithm = "aes-256",
    hasComment = false,
  }: { algorithm?: EncryptionAlgorithm; hasComment?: boolean } = {},
  options?: SavePdfOptions,
): Uint8Array {
  const pdf = loadPdf(makePdf({ objects: ONE_PAGE, trailer: "/ID[<01020304><01020304>]" }));
  const { dict } = Security.create({ algorithm, userPassword: "secret" }, ID);

  drawText(pdf.pages[0], { text: "For everybody", x: 9, y: 50 });
  addPage(pdf);
  addAttachment(pdf, { name: "a.txt", data: bytesOf("For few") }, { description: "A file" });

  if (hasComment) {
    addFileAnnotation(pdf.pages[1], { name: "b.txt", data: bytesOf("For few"), x: 9, y: 9 });
  }

  // As "Encrypt only file attachments" of Acrobat
  dict.set("StmF", PdfName.of("Identity")).set("StrF", PdfName.of("Identity"));
  dict.set("EFF", PdfName.of("StdCF"));
  pdf.security = Security.open(dict, ID, "secret");

  return savePdf(pdf, options);
}

const codeOf = (call: () => unknown): string => {
  try {
    call();
  } catch (error) {
    return error instanceof PdfError ? error.code : String(error);
  }

  return "";
};

const readFile = (pdf: PdfDocument, i = 0): string => textOf(getAttachments(pdf)[i].data);

describe("a file with only its attachments encrypted", () => {
  // Viewers open it. Kradat asked for the password, although the pages need none
  it("can be opened and read without the password", () => {
    for (const algorithm of ["aes-256", "aes-128"] as const) {
      const file = makeLocked({ algorithm });
      const pdf = loadPdf(file);
      const [attachment] = getAttachments(pdf);

      expect(textOf(file)).not.toContain("For few");
      expect(extractText(pdf.pages[0]).text).toBe("For everybody");
      expect(attachment.name).toBe("a.txt");
      expect(attachment.description).toBe("A file");
      expect(codeOf(() => attachment.data)).toBe("password");
      expect(pdf.protection?.isOwner).toBe(false);

      // Somebody who gives one wants to read them
      expect(codeOf(() => loadPdf(file, { password: "wrong" }))).toBe("password");
      expect(readFile(loadPdf(file, { password: "secret" }))).toBe("For few");
    }
  });

  it("still asks for the password if the pages need it", () => {
    const pdf = createPdf();

    addPage(pdf);
    protectPdf(pdf, { userPassword: "secret" });
    expect(codeOf(() => loadPdf(savePdf(pdf)))).toBe("password");
  });

  it("can be changed and saved, and the attachments stay as they are", () => {
    for (const algorithm of ["aes-256", "aes-128"] as const) {
      for (const incremental of [false, true]) {
        for (const objectStreams of [false, true]) {
          const pdf = loadPdf(makeLocked({ algorithm }, { objectStreams }));

          updateInfo(pdf, { title: "New" });

          const saved = savePdf(pdf, { incremental, objectStreams });

          expect(codeOf(() => readFile(loadPdf(saved)))).toBe("password");
          expect(readFile(loadPdf(saved, { password: "secret" }))).toBe("For few");
          expect(loadPdf(saved).info.title).toBe("New");
        }
      }
    }
  });

  it("keeps the number that the key of an attachment comes from", () => {
    // The key of an object is made from its number and its generation
    const { dict } = Security.create({ algorithm: "aes-128", userPassword: "secret" }, ID);

    dict.set("StmF", PdfName.of("Identity")).set("StrF", PdfName.of("Identity"));
    dict.set("EFF", PdfName.of("StdCF"));

    const security = Security.open(dict, ID, "secret");
    const source = loadPdf(makeLocked({ algorithm: "aes-128" }), { password: "secret" });
    const { stream } = getAttachments(source)[0] as unknown as { stream: never };
    const encrypted = security.encrypt(stream, 7, 3);
    const locked = Security.open(dict, ID);
    const again = locked.encrypt(locked.decrypt(encrypted, 7, 3), 7, 3);

    expect(again).toEqual(encrypted);
  });

  it("needs the password for what reads or encrypts attachments", () => {
    const file = makeLocked();
    const pdf = loadPdf(file);
    const target = createPdf();

    expect(codeOf(() => addAttachment(pdf, { name: "b.txt", data: bytesOf("b") }))).toBe(
      "password",
    );
    expect(codeOf(() => protectPdf(pdf, { userPassword: "new" }))).toBe("password");
    expect(codeOf(() => unprotectPdf(pdf))).toBe("password");
    expect(codeOf(() => mergePdfs([file]))).toBe("password");
    expect(codeOf(() => addPagesFrom(target, pdf))).toBe("password");
    // Nothing is there twice if the app asks for the password and tries it again
    expect(target.pages).toHaveLength(0);
    expect(extractPages(pdf, [0], { onWarning: () => undefined }).pages).toHaveLength(1);
    expect(readFile(mergePdfs([loadPdf(file, { password: "secret" })]))).toBe("For few");

    // Nobody needs it to remove one
    removeAttachment(pdf, "a.txt");
    expect(getAttachments(loadPdf(savePdf(pdf)))).toEqual([]);

    const withComment = loadPdf(makeLocked({ hasComment: true }));
    const quiet = { onWarning: () => undefined };

    expect(codeOf(() => extractPages(withComment, [1], quiet))).toBe("password");
    expect(codeOf(() => extractPages(withComment, [0], quiet))).toBe("");
  });

  it("can be signed and checked without the password", async () => {
    const pdf = loadPdf(makeLocked());
    const file = await saveSignedPdf(
      pdf,
      {
        entries: { Filter: PdfName.of("Adobe.PPKLite"), Reason: PdfString.ofText("Agreed") },
        size: 10,
        sign: () => Promise.resolve(bytesOf("signature")),
      },
      { allowedChanges: "forms" },
    );

    updateInfo(pdf, { title: "Later" });

    const [check] = await checkSignatures(savePdf(pdf));

    expect(check.laterChanges).toEqual([{ type: "info" }]);
    expect(readFile(loadPdf(file, { password: "secret" }))).toBe("For few");
  });
});
