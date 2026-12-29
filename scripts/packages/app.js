/**
 * Uses the packages like an app that has installed them. `test.ts` runs it everywhere, and
 * compares what it gives.
 */

import { harfbuzz } from "@kradat/plugin-harfbuzz";
import { thaiBreak } from "@kradat/plugin-thai-break";
import { checkSignatures, readP12, sign } from "@kradat/sign";
import { verifyStandards } from "@kradat/standards";
import { drawSvg } from "@kradat/svg";
import { readAxes, variableFont } from "@kradat/variable-fonts";
import { readWoff2 } from "@kradat/woff2";
import { findText, Font, PdfDocument, PdfError, readText } from "kradat";

/** @param {(name: string) => Promise<Uint8Array | ArrayBuffer>} load Gives the bytes of a file */
export async function run(load) {
  const [fontFile, logo, p12, woff2File, variableFile] = await Promise.all(
    ["font.ttf", "logo.png", "rsa.p12", "font.woff2", "variable.ttf"].map(load),
  );
  const plugins = [await harfbuzz(), thaiBreak({ words: ["บางน้ำเปรี้ยว"] })];
  const font = Font.load(fontFile);
  const pdf = PdfDocument.create({ plugins });
  const page = pdf.addPage();
  const place = { x: 40, font };

  pdf.info.title = "Water bill";
  page.drawImage(logo, { x: 40, y: 20, width: 20 });
  page.drawText("Invoice INV-001", { x: 40, y: 60, font: "Helvetica-Bold" });

  const { lines } = page.drawText("สั่งครัวซองต์ไปส่งที่อำเภอบางน้ำเปรี้ยว", {
    ...place,
    y: 100,
    width: 90,
  });

  page.drawText("مرحبا INV-001 بالعالم", { ...place, y: 200, width: 400 });
  page.drawText("ភាសាខ្មែរ हिन्दी", { ...place, y: 240 });

  const drawing = drawSvg(page, '<svg width="96" height="48"><text y="40">Paid</text></svg>', {
    ...{ x: 40, y: 320 },
  });

  pdf.attachments.add("bill.xml", new TextEncoder().encode("<bill/>"));
  pdf.form.addTextField("name", { ...place, page, y: 280, width: 200, height: 20 });
  pdf.protect({ userPassword: "secret" });

  const file = pdf.save();
  let error;

  try {
    PdfDocument.load(file);
  } catch (caught) {
    error = caught instanceof PdfError && caught.code;
  }

  const copy = PdfDocument.load(file, { password: "secret", plugins });

  copy.form.fonts = [font];
  copy.form.fill({ name: "ใจดี" });
  copy.unprotect();

  const signer = await readP12(p12, "secret");
  const signed = await sign(copy, { signer, reason: "Approved" });
  // Its authority is not on the internet
  const [check] = await checkSignatures(signed, {
    trustedCertificates: signer.certificates.slice(1),
    checkRevocation: "none",
  });
  const merged = PdfDocument.merge([signed, PdfDocument.create()]);
  const attachment = merged.attachments.get("bill.xml")?.data ?? new Uint8Array(0);
  const archive = PdfDocument.create({ tagged: true });

  archive.addPage().drawText("Invoice", { ...place, y: 40 });
  verifyStandards(archive, ["PDF/A-3a", "PDF/UA-1"], { title: "Invoice", language: "en" });

  const kept = PdfDocument.load(archive.save()).standards;
  let refused = "";
  const wrong = PdfDocument.create({
    onError: ({ code }) => {
      refused = code;
    },
  });

  wrong.addPage().drawText("Invoice", { x: 40, y: 40 });
  verifyStandards(wrong, ["PDF/A-3u"]);

  const notKept = PdfDocument.load(wrong.save()).standards;
  // Browsers unpack it with code of Kradat, and the others with their own
  const webFont = readWoff2(woff2File);
  const bold = Font.load(variableFont(variableFile, { wght: 900 }));
  const { width } = pdf.addPage().drawText("A", { x: 40, y: 40, size: 10, font: bold });
  // The types say that this is possible, which is not so for all arrays of bytes
  const blob = new Blob([file, signed, attachment, check.signedFile]);

  return {
    error,
    title: copy.info.title,
    text: readText(merged.pages[0]).text,
    found: findText(merged, "INV-001").map(({ box }) => [box.x, box.y].map(Math.round)),
    lines: lines.map(({ text }) => text),
    name: merged.form.textField("name").value,
    attachment: new TextDecoder().decode(attachment),
    drawing: [drawing.width, drawing.height],
    isComplete: blob.size === file.length + 2 * signed.length + attachment.length,
    standards: [kept, refused, notKept],
    webFont: [Font.load(webFont).supports("A"), webFont.join()],
    look: [readAxes(variableFile), bold.name, width],
    signature: [check.isTrusted, check.reason, check.certificate?.name],
  };
}
