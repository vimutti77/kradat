/**
 * Uses the packages like an app that has installed them. `test.ts` runs it everywhere, and
 * compares what it gives.
 */

import { harfbuzz } from "@kradat/plugin-harfbuzz";
import { thaiBreak } from "@kradat/plugin-thai-break";
import { checkSignatures, readP12, sign } from "@kradat/sign";
import { verifyStandards } from "@kradat/standards";
import { drawSvg } from "@kradat/svg";
import { createStaticFont, readAxes } from "@kradat/variable-fonts";
import { readWoff2 } from "@kradat/woff2";
import {
  addAttachment,
  addPage,
  addTextField,
  createPdf,
  drawImage,
  drawText,
  fillForm,
  findMissingLetters,
  findText,
  getAttachment,
  getTextField,
  loadFont,
  loadPdf,
  mergePdfs,
  PdfError,
  protectPdf,
  readText,
  savePdf,
  setFormFonts,
  unprotectPdf,
} from "kradat";

/** @param {(name: string) => Promise<Uint8Array | ArrayBuffer>} load Gives the bytes of a file */
export async function run(load) {
  const [fontFile, logo, p12, woff2File, variableFile] = await Promise.all(
    ["font.ttf", "logo.png", "rsa.p12", "font.woff2", "variable.ttf"].map(load),
  );
  const plugins = [await harfbuzz(), thaiBreak({ words: ["บางน้ำเปรี้ยว"] })];
  const font = loadFont(fontFile);
  const pdf = createPdf({ plugins });
  const page = addPage(pdf);

  pdf.info.title = "Water bill";
  drawImage(page, { image: logo, x: 40, y: 20 }, { width: 20 });
  drawText(page, { text: "Invoice INV-001", x: 40, y: 60 }, { font: "Helvetica-Bold" });

  const thai = "สั่งครัวซองต์ไปส่งที่อำเภอบางน้ำเปรี้ยว";
  const { lines } = drawText(page, { text: thai, x: 40, y: 100 }, { width: 90, font });

  drawText(page, { text: "مرحبا INV-001 بالعالم", x: 40, y: 200 }, { width: 400, font });
  drawText(page, { text: "ភាសាខ្មែរ हिन्दी", x: 40, y: 240 }, { font });

  const svg = '<svg width="96" height="48"><text y="40">Paid</text></svg>';
  const drawing = drawSvg(page, { svg, x: 40, y: 320 });

  addAttachment(pdf, { name: "bill.xml", data: new TextEncoder().encode("<bill/>") });
  addTextField(pdf, { name: "name", page, x: 40, y: 280, width: 200, height: 20 }, { font });
  protectPdf(pdf, { userPassword: "secret" });

  const file = savePdf(pdf);
  let error;

  try {
    loadPdf(file);
  } catch (caught) {
    error = caught instanceof PdfError && caught.code;
  }

  const copy = loadPdf(file, { password: "secret", plugins });

  setFormFonts(copy, [font]);
  fillForm(copy, { name: "ใจดี" });
  unprotectPdf(copy);

  const signer = await readP12(p12, "secret");
  const signed = await sign(copy, signer, { reason: "Approved" });
  // Its authority is not on the internet
  const [check] = await checkSignatures(signed, {
    trustedCertificates: signer.certificates.slice(1),
    checkRevocation: false,
  });
  const merged = mergePdfs([signed, createPdf()]);
  const attachment = getAttachment(merged, "bill.xml")?.data ?? new Uint8Array(0);
  const archive = createPdf({ tagged: true });

  drawText(addPage(archive), { text: "Invoice", x: 40, y: 40 }, { font });
  verifyStandards(archive, ["PDF/A-3a", "PDF/UA-1"], { title: "Invoice", language: "en" });

  const kept = loadPdf(savePdf(archive)).standards;
  let refused = "";
  const wrong = createPdf({
    onError: ({ code }) => {
      refused = code;
    },
  });

  drawText(addPage(wrong), { text: "Invoice", x: 40, y: 40 });
  verifyStandards(wrong, ["PDF/A-3u"]);

  const notKept = loadPdf(savePdf(wrong)).standards;
  // Browsers unpack it with code of Kradat, and the others with their own
  const webFont = readWoff2(woff2File);
  const bold = loadFont(createStaticFont(variableFile, { wght: 900 }));
  const { width } = drawText(addPage(pdf), { text: "A", x: 40, y: 40 }, { size: 10, font: bold });
  // The types say that this is possible, which is not so for all arrays of bytes
  const blob = new Blob([file, signed, attachment, check.signedFile]);

  return {
    error,
    title: copy.info.title,
    text: readText(merged.pages[0]).text,
    found: findText(merged, "INV-001").map(({ box }) => [box.x, box.y].map(Math.round)),
    lines: lines.map(({ text }) => text),
    name: getTextField(merged, "name").value,
    attachment: new TextDecoder().decode(attachment),
    drawing: [drawing.width, drawing.height],
    isComplete: blob.size === file.length + 2 * signed.length + attachment.length,
    standards: [kept, refused, notKept],
    webFont: [findMissingLetters(loadFont(webFont), "AB"), webFont.join()],
    look: [readAxes(variableFile), bold.name, width],
    signature: [check.isTrusted, check.reason, check.certificate?.name],
  };
}
