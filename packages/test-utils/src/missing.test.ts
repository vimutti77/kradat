/**
 * Tries `null` and an empty text for everything that callers can give in an object. Only `undefined` says that
 * something is not given. All else that is no value was meant to be something, and callers have to hear that it is
 * not there. What there is to try comes from the types, so that nothing new is left out.
 */

import { thaiBreak } from "@kradat/plugin-thai-break";
import { webp } from "@kradat/plugin-webp";
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import {
  addAttachment,
  addBookmark,
  addButton,
  addCheckbox,
  addDropdown,
  addEllipseAnnotation,
  addFieldPlace,
  addFileAnnotation,
  addInkAnnotation,
  addLayer,
  addLineAnnotation,
  addLink,
  addListBox,
  addMarkup,
  addNote,
  addPage,
  addPagesFrom,
  addPolygonAnnotation,
  addPolyLineAnnotation,
  addRadioGroup,
  addRectangleAnnotation,
  addReply,
  addSignatureField,
  addStampAnnotation,
  addTag,
  addTextBoxAnnotation,
  addTextField,
  type Canvas,
  checkSignatures,
  createPdf,
  createSigner,
  createStamp,
  decodeStream,
  drawEllipse,
  drawGroup,
  drawImage,
  drawLine,
  drawPage,
  drawPath,
  drawRectangle,
  drawStamp,
  drawSvg,
  drawTable,
  drawText,
  extendSignatures,
  extractFontAxes,
  extractImages,
  extractPages,
  extractStaticFont,
  extractText,
  extractTextIn,
  fillForm,
  findMissingLetters,
  findText,
  flattenLayers,
  getStandardFont,
  inch,
  layoutText,
  loadFont,
  loadP12,
  loadPdf,
  loadSvg,
  mergePdfs,
  mm,
  movePage,
  parseCertificates,
  type PdfButton,
  PdfDict,
  type PdfDocument,
  PdfError,
  type PdfLink,
  type PdfPage,
  type PdfStamp,
  PdfStream,
  protectPdf,
  redact,
  removeAttachment,
  reportError,
  reportWarning,
  saveImage,
  savePdf,
  setFormFonts,
  setInfoEntry,
  setTargetStandards,
  sign,
  type Signer,
  timestampPdf,
  updateAnnotation,
  updateBookmark,
  updateField,
  updateInfo,
  updateLayer,
  updatePage,
  updatePdf,
  updateXmpProperties,
} from "kradat";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

import { alternativesOf, split } from "../../../scripts/site/declarations.ts";
import { joinTables, makeTrueType, trueTypeTables } from "./make-font";
import { makePng } from "./make-image";
import { makeFvar } from "./make-variable-font";
import { readTypes } from "./public-types";

const AT = { x: 10, y: 20 };
const SIZE = { width: 30, height: 40 };
const BOX = { ...AT, ...SIZE };
const LINE = { from: { x: 0, y: 0 }, to: { x: 9, y: 9 } };
const QUAD = [AT, { x: 40, y: 20 }, { x: 40, y: 60 }, { x: 10, y: 60 }] as const;
const POINTS = [LINE.from, LINE.to, { x: 0, y: 9 }];
const SMALL = { x: 0, y: 0, width: 5, height: 5 };
const DATA = new Uint8Array(1);
const URL = "https://example.com";
const URL_ACTION = { type: "SubmitForm", url: URL } as const;
const SVG = "<svg width='9' height='9'><text>a</text></svg>";
const PICTURE = makePng({
  ...{ width: 1, height: 1, bits: 8, type: 0, data: deflateSync(new Uint8Array(2)) },
});
const GLYPHS = [
  { name: ".notdef", width: 500 },
  { name: "a", chars: "a", width: 500 },
];
const FONT = makeTrueType(GLYPHS);
const VARIABLE_FONT = joinTables({
  ...trueTypeTables(GLYPHS),
  fvar: makeFvar([{ tag: "wght", min: 100, usual: 400, max: 900 }]),
});
const SIGNED = readFileSync("packages/kradat/fixtures/signatures/sha1.pdf");

/** Gives the object of a call as it is tried: with a value that is none, or without the option */
type Change = <T extends object>(value: T) => T;
type Call = (page: PdfPage, pdf: PdfDocument, change: Change) => unknown;

const textOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");
const field = (page: PdfPage) => ({ name: "a", page, ...BOX });
const signer = (): Promise<Signer> =>
  loadP12(readFileSync("packages/kradat/fixtures/signatures/rsa.p12"), "secret");
const newLink = (page: PdfPage): PdfLink => addLink(page, { area: BOX, target: { url: URL } });
const newButton = (page: PdfPage, pdf: PdfDocument): PdfButton => addButton(pdf, field(page));
const newFile = (): Uint8Array<ArrayBuffer> => {
  const pdf = createPdf();

  drawText(addPage(pdf), { text: "a", ...AT });

  return savePdf(pdf);
};

function stampOf(pdf: PdfDocument): PdfStamp {
  const stamp = createStamp(pdf, SIZE);

  drawRectangle(stamp, BOX);

  return stamp;
}

/**
 * One for each parameter that takes an object, by the names of the function and the parameter, or several if there
 * can be different objects
 */
const PARAMETERS: Record<string, Call | readonly Call[]> = {
  "addMarkup(area)": [
    (page, _, change) => addMarkup(page, change(BOX)),
    (page, _, change) => addMarkup(page, change({ quads: [QUAD] })),
  ],
  "addMarkup(options)": (page, _, change) => addMarkup(page, BOX, change({})),
  "addNote(note)": (page, _, change) => addNote(page, change({ contents: "a", ...AT })),
  "addNote(options)": (page, _, change) => addNote(page, { contents: "a", ...AT }, change({})),
  "addTextBoxAnnotation(text)": (page, _, change) =>
    addTextBoxAnnotation(page, change({ text: "a", ...AT })),
  "addTextBoxAnnotation(options)": (page, _, change) =>
    addTextBoxAnnotation(page, { text: "a", ...AT }, change({})),
  "addStampAnnotation(stamp)": (page, pdf, change) =>
    addStampAnnotation(page, change({ stamp: stampOf(pdf), ...AT })),
  "addStampAnnotation(options)": (page, pdf, change) =>
    addStampAnnotation(page, { stamp: stampOf(pdf), ...AT }, change({})),
  "addFileAnnotation(file)": (page, _, change) =>
    addFileAnnotation(page, change({ name: "a", data: DATA, ...AT })),
  "addFileAnnotation(options)": (page, _, change) =>
    addFileAnnotation(page, { name: "a", data: DATA, ...AT }, change({})),
  "addReply(options)": (page, _, change) => addReply(addMarkup(page, BOX), "a", change({})),
  "addLink(link)": (page, _, change) =>
    addLink(page, change({ area: BOX, target: { url: "https://example.com" } })),
  "addLink(options)": (page, _, change) =>
    addLink(page, { area: BOX, target: { url: "https://example.com" } }, change({})),
  "addLineAnnotation(line)": (page, _, change) => addLineAnnotation(page, change(LINE)),
  "addLineAnnotation(options)": (page, _, change) => addLineAnnotation(page, LINE, change({})),
  "addPolyLineAnnotation(options)": (page, _, change) =>
    addPolyLineAnnotation(page, POINTS, change({})),
  "addRectangleAnnotation(box)": (page, _, change) => addRectangleAnnotation(page, change(BOX)),
  "addRectangleAnnotation(options)": (page, _, change) =>
    addRectangleAnnotation(page, BOX, change({})),
  "addEllipseAnnotation(ellipse)": [
    (page, _, change) => addEllipseAnnotation(page, change({ ...AT, radius: 5 })),
    (page, _, change) => addEllipseAnnotation(page, change({ ...AT, radiusX: 5, radiusY: 6 })),
  ],
  "addEllipseAnnotation(options)": (page, _, change) =>
    addEllipseAnnotation(page, { ...AT, radius: 5 }, change({})),
  "addPolygonAnnotation(options)": (page, _, change) =>
    addPolygonAnnotation(page, POINTS, change({})),
  "addInkAnnotation(options)": (page, _, change) => addInkAnnotation(page, [POINTS], change({})),
  "addPagesFrom(options)": (_, pdf, change) => addPagesFrom(pdf, loadPdf(newFile()), change({})),
  "addAttachment(file)": (_, pdf, change) => addAttachment(pdf, change({ name: "a", data: DATA })),
  "addAttachment(options)": (_, pdf, change) =>
    addAttachment(pdf, { name: "a", data: DATA }, change({})),
  "addBookmark(options)": (_, pdf, change) => addBookmark(pdf, "a", change({})),
  "createPdf(options)": (_, _pdf, change) => {
    const pdf = createPdf(change({}));

    drawText(addPage(pdf), { text: "a", ...AT });

    return savePdf(pdf);
  },
  "drawPage(page)": (page, _, change) =>
    drawPage(page, change({ page: loadPdf(newFile()).pages[0], ...AT })),
  "drawPage(options)": (page, _, change) =>
    drawPage(page, { page: loadPdf(newFile()).pages[0], ...AT }, change({})),
  "flattenLayers(options)": (_, pdf, change) => flattenLayers(pdf, change({})),
  "setInfoEntry(entry)": (_, pdf, change) => setInfoEntry(pdf, change({ name: "a", value: "b" })),
  "updateXmpProperties(properties)": (_, pdf, change) =>
    updateXmpProperties(
      pdf,
      change({
        ...{ namespace: "https://example.com/", prefix: "a", description: "b" },
        values: { c: "d" },
      }),
    ),
  "addLayer(options)": (_, pdf, change) => addLayer(pdf, "a", change({})),
  "loadPdf(options)": (_, _pdf, change) => savePdf(loadPdf(newFile(), change({}))),
  "mergePdfs(options)": (_, _pdf, change) => savePdf(mergePdfs([newFile()], change({}))),
  "extractPages(options)": (_, pdf, change) => savePdf(extractPages(pdf, [0], change({}))),
  "addPage(options)": (_, pdf, change) => addPage(pdf, change({})),
  "movePage(move)": (page, pdf, change) => movePage(pdf, change({ page, to: 0 })),
  "protectPdf(options)": (_, pdf, change) =>
    protectPdf(pdf, change({ userPassword: "a", ownerPassword: "b" })),
  "redact(areas)": [
    (page, pdf, change) => redact(pdf, change({ page, ...BOX })),
    (page, pdf, change) => redact(pdf, change({ page, quads: [QUAD] })),
  ],
  "redact(area)": [
    (page, _, change) => redact(page, change(BOX)),
    (page, _, change) => redact(page, change({ quads: [QUAD] })),
  ],
  "redact(options)": (page, _, change) => redact(page, BOX, change({ text: "a" })),
  "savePdf(options)": (_, pdf, change) => savePdf(pdf, change({})),
  "loadFont(options)": (_, _pdf, change) => loadFont(FONT, change({})),
  "addTextField(field)": (page, pdf, change) => addTextField(pdf, change(field(page))),
  "addTextField(options)": (page, pdf, change) => addTextField(pdf, field(page), change({})),
  "addCheckbox(field)": (page, pdf, change) => addCheckbox(pdf, change(field(page))),
  "addCheckbox(options)": (page, pdf, change) => addCheckbox(pdf, field(page), change({})),
  "addRadioGroup(group)": (page, pdf, change) =>
    addRadioGroup(pdf, change({ name: "a", options: [{ page, ...BOX, value: "b" }] })),
  "addRadioGroup(options)": (page, pdf, change) =>
    addRadioGroup(pdf, { name: "a", options: [{ page, ...BOX, value: "b" }] }, change({})),
  "addDropdown(field)": (page, pdf, change) =>
    addDropdown(pdf, change({ ...field(page), options: ["b"] })),
  "addDropdown(options)": (page, pdf, change) =>
    addDropdown(pdf, { ...field(page), options: ["b"] }, change({})),
  "addListBox(field)": (page, pdf, change) =>
    addListBox(pdf, change({ ...field(page), options: ["b"] })),
  "addListBox(options)": (page, pdf, change) =>
    addListBox(pdf, { ...field(page), options: ["b"] }, change({})),
  "addButton(field)": (page, pdf, change) => addButton(pdf, change(field(page))),
  "addButton(options)": (page, pdf, change) => addButton(pdf, field(page), change({})),
  "addSignatureField(field)": (page, pdf, change) =>
    addSignatureField(pdf, change({ name: "a", page })),
  "addSignatureField(options)": (page, pdf, change) =>
    addSignatureField(pdf, { name: "a", page }, change({})),
  "updateAnnotation(changes)": [
    (page, _, change) => {
      const link = newLink(page);

      updateAnnotation(link, { contents: "a", author: "b", visible: false });
      updateAnnotation(link, change({}));
    },
    // Only links lead to something
    (page, _, change) => updateAnnotation(addNote(page, { contents: "a", ...AT }), change({})),
  ],
  "updateBookmark(changes)": (page, pdf, change) => {
    const bookmark = addBookmark(pdf, "a", { target: { page }, bold: true, color: "#f00" });

    updateBookmark(bookmark, { italic: true, open: false });
    updateBookmark(bookmark, change({}));
  },
  "updateField(changes)": [
    (page, pdf, change) => {
      const style = { fontSize: 9, color: "#f00", align: "right" } as const;
      const text = addTextField(pdf, field(page), { value: "b", label: "c", ...style });

      updateField(text, { readOnly: true, required: true });
      updateField(text, change({}));
    },
    (page, pdf, change) =>
      updateField(addCheckbox(pdf, field(page), { value: true, color: "#f00" }), change({})),
    (page, pdf, change) => {
      const options = [{ page, ...BOX, value: "b" }];

      updateField(addRadioGroup(pdf, { name: "a", options }, { value: "b" }), change({}));
    },
    (page, pdf, change) =>
      updateField(addDropdown(pdf, { ...field(page), options: ["b"] }, { value: "b" }), change({})),
    (page, pdf, change) =>
      updateField(
        addListBox(pdf, { ...field(page), options: ["b", "c"] }, { value: ["b"] }),
        change({}),
      ),
    (page, pdf, change) =>
      updateField(addButton(pdf, field(page), { text: "b", action: URL_ACTION }), change({})),
    (page, pdf, change) => updateField(addSignatureField(pdf, { name: "a", page }), change({})),
  ],
  "updateInfo(changes)": (_, pdf, change) => {
    const date = new Date(0);

    updateInfo(pdf, { title: "a", author: "b", subject: "c", keywords: ["d", "e"] });
    updateInfo(pdf, { creator: "f", producer: "g", created: date, modified: date });
    updateInfo(pdf, change({}));
  },
  "updateLayer(changes)": (_, pdf, change) => {
    const layer = addLayer(pdf, "a", { visible: false, print: true, locked: true });

    updateLayer(layer, change({}));
  },
  "updatePage(changes)": (page, _, change) => {
    const boxes = { cropBox: BOX, bleedBox: BOX, trimBox: BOX, artBox: BOX };

    updatePage(page, { rotation: 90, mediaBox: { x: 0, y: 0, width: 99, height: 98 }, ...boxes });
    updatePage(page, change({}));
  },
  "updatePdf(changes)": (_, pdf, change) => {
    updatePdf(pdf, { language: "en", direction: "rtl", pageLabels: [{ from: 0, prefix: "a" }] });
    updatePdf(pdf, change({}));
  },
  "addFieldPlace(place)": [
    (page, pdf, change) => addFieldPlace(addTextField(pdf, field(page)), change({ page, ...BOX })),
    (page, pdf, change) =>
      addFieldPlace(
        addRadioGroup(pdf, { name: "a", options: [{ page, ...BOX, value: "b" }] }),
        change({ page, ...BOX, value: "b" }),
      ),
  ],
  "addFieldPlace(options)": (page, pdf, change) =>
    addFieldPlace(addTextField(pdf, field(page), { value: "b" }), { page, ...BOX }, change({})),
  "drawGroup(options)": (page, _, change) =>
    drawGroup(page, change({}), () => drawRectangle(page, BOX)),
  "drawImage(image)": (page, _, change) => drawImage(page, change({ image: PICTURE, ...AT })),
  "drawImage(options)": (page, _, change) => drawImage(page, { image: PICTURE, ...AT }, change({})),
  "drawStamp(stamp)": (page, pdf, change) =>
    drawStamp(page, change({ stamp: stampOf(pdf), ...AT })),
  "drawStamp(options)": (page, pdf, change) =>
    drawStamp(page, { stamp: stampOf(pdf), ...AT }, change({})),
  "drawRectangle(box)": (page, _, change) => drawRectangle(page, change(BOX)),
  "drawRectangle(options)": (page, _, change) => drawRectangle(page, BOX, change({})),
  "drawEllipse(ellipse)": [
    (page, _, change) => drawEllipse(page, change({ ...AT, radius: 5 })),
    (page, _, change) => drawEllipse(page, change({ ...AT, radiusX: 5, radiusY: 6 })),
  ],
  "drawEllipse(options)": (page, _, change) => drawEllipse(page, { ...AT, radius: 5 }, change({})),
  "drawLine(line)": (page, _, change) => drawLine(page, change(LINE)),
  "drawLine(options)": (page, _, change) => drawLine(page, LINE, change({})),
  "drawPath(options)": (page, _, change) => drawPath(page, "M 0 0 H 9 V 9 Z", change({})),
  "layoutText(options)": (page, _, change) =>
    drawText(page, { layout: layoutText(page, "a b", change({})), ...AT }),
  "drawText(text)": (page, _, change) => drawText(page, change({ text: "a", ...AT })),
  "drawText(options)": (page, _, change) => drawText(page, { text: "a", ...AT }, change({})),
  "drawText(layout)": (page, _, change) =>
    drawText(page, change({ layout: layoutText(page, "a"), ...AT })),
  "reportError(options)": (page, _, change) =>
    reportError(page, new PdfError("invalid-use", ""), change({})),
  "reportWarning(options)": (page, _, change) =>
    reportWarning(page, new PdfError("invalid-use", ""), change({})),
  "saveImage(options)": (_, _pdf, change) => {
    const pdf = createPdf();

    drawImage(addPage(pdf), { image: PICTURE, ...AT });

    return saveImage(extractImages(loadPdf(savePdf(pdf)).pages[0])[0], change({}));
  },
  "createStamp(size)": (page, pdf, change) =>
    drawStamp(page, { stamp: createStamp(pdf, change(SIZE)), ...AT }),
  "drawTable(table)": (page, _, change) => drawTable(page, change({ rows: [["a"]], ...AT })),
  "drawTable(options)": (page, _, change) =>
    drawTable(page, { rows: [["a"], ["b"]], ...AT }, change({})),
  "addTag(tag)": (_, _pdf, change) => {
    const pdf = createPdf({ tagged: true });

    const row = addTag(addTag(pdf.tags, "Table"), "TR");

    drawText(addPage(pdf), { text: "a", ...AT }, { tag: addTag(row, change({ name: "TH" })) });

    return savePdf(pdf);
  },
  "decodeStream(options)": (_, _pdf, change) =>
    decodeStream(new PdfStream(new PdfDict({}), DATA), change({})),
  "extractTextIn(area)": [
    (page, _, change) => extractTextIn(extractText(page), change(BOX)),
    (page, _, change) => extractTextIn(extractText(page), change({ quads: [QUAD] })),
  ],
  "extractText(options)": (page, _, change) => extractText(page, change({})),
  "findText(options)": (page, _, change) => findText(page, "a", change({})),
  "thaiBreak(options)": (_, _pdf, change) => thaiBreak(change({})),
  "webp(options)": (_, _pdf, change) => webp(change({})),
  "checkSignatures(options)": (_, _pdf, change) => checkSignatures(SIGNED, change({})),
  "extendSignatures(options)": (_, _pdf, change) => extendSignatures(SIGNED, [], change({})),
  "sign(signer)": async (_, pdf, change) => sign(pdf, change(await signer())),
  "sign(options)": async (_, pdf, change) => sign(pdf, await signer(), change({})),
  "timestampPdf(options)": (_, pdf, change) =>
    timestampPdf(pdf, () => Promise.resolve(new Uint8Array(1)), change({})),
  "createSigner(certifiedKey)": async (_, _pdf, change) => {
    const { certificates } = await signer();
    const { privateKey } = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);

    return createSigner(change({ key: privateKey, certificates }));
  },
  "drawSvg(svg)": (page, _, change) => drawSvg(page, change({ svg: SVG, ...AT })),
  "drawSvg(options)": (page, _, change) => drawSvg(page, { svg: SVG, ...AT }, change({})),
  "extractFontAxes(options)": (_, _pdf, change) => extractFontAxes(VARIABLE_FONT, change({})),
  "extractStaticFont(options)": (_, _pdf, change) =>
    extractStaticFont(VARIABLE_FONT, {}, change({})),
};

/** One for each object that is a part of another one, by the name of its type or else those of its members */
const PARTS: Record<string, Call | readonly Call[]> = {
  AreaOnPage: [
    (page, pdf, change) => redact(pdf, [change({ page, ...BOX })]),
    (page, pdf, change) => redact(pdf, [change({ page, quads: [QUAD] })]),
  ],
  "{ quads }": (page, _, change) => addMarkup(page, change({ quads: [QUAD] })),
  TextRun: (page, _, change) => drawText(page, { text: ["b", change({ text: "a" })], ...AT }),
  "{ gray }": (page, _, change) => drawRectangle(page, BOX, { fill: change({ gray: 0.5 }) }),
  "{ rgb }": (page, _, change) => drawRectangle(page, BOX, { fill: change({ rgb: [1, 0, 0] }) }),
  "{ cmyk }": (page, _, change) =>
    drawRectangle(page, BOX, { fill: change({ cmyk: [1, 0, 0, 0] }) }),
  LinearGradient: (page, _, change) =>
    drawRectangle(page, BOX, { fill: change({ linear: ["#fff", "#000"] }) }),
  RadialGradient: (page, _, change) =>
    drawRectangle(page, BOX, { fill: change({ radial: ["#fff", "#000"] }) }),
  "{ color, at, opacity }": (page, _, change) =>
    drawRectangle(page, BOX, { fill: { linear: [change({ color: "#fff" }), "#000"] } }),
  Point: (page, _, change) => addPolygonAnnotation(page, [change(AT), ...POINTS]),
  "{ stroke, strokeWidth, dash, dashOffset, cap, join, miterLimit, hollow }": (page, _, change) =>
    drawText(page, { text: "a", ...AT }, { outline: change({ stroke: "#000" }) }),
  Destination: [
    (page, _, change) => addLink(page, { area: BOX, target: change({ page }) }),
    (page, _, change) => updateAnnotation(newLink(page), { target: change({ page }) }),
    (page, pdf, change) => addBookmark(pdf, "a", { target: change({ page }) }),
    (page, pdf, change) => updateBookmark(addBookmark(pdf, "a"), { target: change({ page }) }),
    (page, pdf, change) => addButton(pdf, field(page), { action: change({ page }) }),
    (page, pdf, change) => updateField(newButton(page, pdf), { action: change({ page }) }),
  ],
  "{ url }": [
    (page, _, change) => addLink(page, { area: BOX, target: change({ url: URL }) }),
    (page, _, change) => updateAnnotation(newLink(page), { target: change({ url: URL }) }),
    (_, pdf, change) => addBookmark(pdf, "a", { target: change({ url: URL }) }),
    (_, pdf, change) => updateBookmark(addBookmark(pdf, "a"), { target: change({ url: URL }) }),
    (page, pdf, change) => addButton(pdf, field(page), { action: change({ url: URL }) }),
    (page, pdf, change) => updateField(newButton(page, pdf), { action: change({ url: URL }) }),
  ],
  Box: (page, _, change) => drawGroup(page, { clip: change(BOX) }, () => {}),
  "{ width, height }": (_, pdf, change) => addPage(pdf, { size: change(SIZE) }),
  "{ width, height, x, y, radius }": (page, _, change) =>
    drawGroup(page, { clip: change(BOX) }, () => {}),
  TagDetails: (_, _pdf, change) => {
    const pdf = createPdf({ tagged: true });

    drawGroup(addPage(pdf), { tag: "Table" }, table =>
      drawGroup(table, { tag: "TR" }, row =>
        drawText(row, { text: "a", ...AT }, { tag: change({ name: "TH" }) }),
      ),
    );

    return savePdf(pdf);
  },
  RadioButton: (page, pdf, change) =>
    addRadioGroup(pdf, { name: "a", options: [change({ page, ...BOX, value: "b" })] }),
  FieldOption: (page, pdf, change) =>
    addDropdown(pdf, { ...field(page), options: [change({ value: "b", label: "c" })] }),
  SubmitFormAction: [
    (page, pdf, change) => addButton(pdf, field(page), { action: change(URL_ACTION) }),
    (page, pdf, change) => updateField(newButton(page, pdf), { action: change(URL_ACTION) }),
  ],
  ResetFormAction: [
    (page, pdf, change) => addButton(pdf, field(page), { action: change({ type: "ResetForm" }) }),
    (page, pdf, change) =>
      updateField(newButton(page, pdf), { action: change({ type: "ResetForm" }) }),
  ],
  PrintAction: [
    (page, pdf, change) => addButton(pdf, field(page), { action: change({ type: "Print" }) }),
    (page, pdf, change) => updateField(newButton(page, pdf), { action: change({ type: "Print" }) }),
  ],
  'Omit<TextStyle, "link">': (page, _, change) =>
    drawText(
      page,
      { text: [{ text: "a", link: { url: "https://example.com" } }], ...AT },
      { linkStyle: change({}) },
    ),
  TableCell: (page, _, change) => drawTable(page, { rows: [[change({ text: "a" })]], ...AT }),
  TableColumn: (page, _, change) =>
    drawTable(page, { rows: [["a"], ["b"]], ...AT }, { columns: [change({})] }),
  CellStyle: (page, _, change) =>
    drawTable(page, { rows: [["a"], ["b"]], ...AT }, { head: [["c"]], headStyle: change({}) }),
  "{ top, right, bottom, left }": (page, _, change) =>
    drawTable(page, { rows: [[{ text: "a", lines: change({}) }]], ...AT }),
  TableLineStyle: (page, _, change) =>
    drawTable(page, { rows: [[{ text: "a", lines: { top: change({ stroke: "#000" }) } }]], ...AT }),
  Pattern: (page, _, change) =>
    drawRectangle(page, BOX, {
      fill: change({ pattern: (canvas: Canvas) => drawRectangle(canvas, SMALL), ...SMALL }),
    }),
  PdfPlugin: (_, _pdf, change) => {
    const pdf = createPdf({ plugins: [change({ name: "a" })] });

    drawText(addPage(pdf), { text: "a", ...AT });

    return savePdf(pdf);
  },
  Permissions: (_, pdf, change) =>
    protectPdf(pdf, { userPassword: "a", ownerPassword: "b", permissions: change({}) }),
  "{ name, hash }": async (_, pdf, change) => {
    const who = await signer();

    return sign(pdf, {
      ...who,
      algorithm: change(who.algorithm as { name: "RSA-PSS"; hash: "SHA-256" }),
    });
  },
  "{ name }": async (_, pdf, change) => {
    const who = await loadP12(
      readFileSync("packages/kradat/fixtures/signatures/ed25519-empty.p12"),
      "",
    );

    return sign(pdf, { ...who, algorithm: change({ name: "Ed25519" }) });
  },
  PageLabels: (_, pdf, change) => {
    updatePdf(pdf, { pageLabels: [change({ from: 0 })] });
  },
};

/** One for each parameter that is a text, a number or a list, by the names of the function and the parameter */
const ALONE: Record<string, (value: never, page: PdfPage, pdf: PdfDocument) => unknown> = {
  "addBookmark(title)": (title, _, pdf) => addBookmark(pdf, title),
  "addInkAnnotation(lines)": (lines, page) => addInkAnnotation(page, lines),
  "addLayer(name)": (name, _, pdf) => addLayer(pdf, name),
  "addPolyLineAnnotation(points)": (points, page) => addPolyLineAnnotation(page, points),
  "addPolygonAnnotation(points)": (points, page) => addPolygonAnnotation(page, points),
  "addReply(contents)": (contents, page) => addReply(addMarkup(page, BOX), contents),
  "addTag(tag)": tag => addTag(createPdf({ tagged: true }).tags, tag),
  "extractStaticFont(axes)": axes => extractStaticFont(VARIABLE_FONT, axes),
  "drawPath(path)": (path, page) => drawPath(page, path),
  "extendSignatures(trustedCertificates)": certificates => extendSignatures(SIGNED, certificates),
  "extractPages(pages)": (pages, _, pdf) => extractPages(pdf, pages),
  "fillForm(values)": (values, _, pdf) => fillForm(pdf, values),
  "findMissingLetters(text)": text => findMissingLetters(getStandardFont("Courier"), text),
  "findText(query)": (query, page) => findText(page, query),
  "inch(value)": (value, page) => drawText(page, { text: "a", x: inch(value), y: 0 }),
  "layoutText(content)": (content, page) => layoutText(page, content),
  "loadSvg(file)": file => loadSvg(file),
  "mergePdfs(sources)": sources => mergePdfs(sources),
  "mm(value)": (value, page) => drawText(page, { text: "a", x: mm(value), y: 0 }),
  "parseCertificates(file)": file => parseCertificates(file),
  "loadP12(password)": password =>
    loadP12(readFileSync("packages/kradat/fixtures/signatures/rsa.p12"), password),
  "redact(area)": (area, page) => redact(page, area),
  "redact(areas)": (areas, _, pdf) => redact(pdf, areas),
  "removeAttachment(file)": (file, _, pdf) => removeAttachment(pdf, file),
  "setFormFonts(fonts)": (fonts, _, pdf) => setFormFonts(pdf, fonts),
  "setTargetStandards(standards)": (standards, _, pdf) => setTargetStandards(pdf, standards),
  "timestampPdf(timestamp)": (timestamp, _, pdf) => timestampPdf(pdf, timestamp),
};

/** Nobody may go on without a value there, so these stop production too */
const STOPS = [
  ...["checkSignatures(options)", "extendSignatures(options)", "flattenLayers(options)"],
  ...["protectPdf(options)", "sign(options)", "thaiBreak(options)", "timestampPdf(options)"],
  "webp(options)",
  "Permissions",
];

/** Without these, more would be sent or emptied than somebody wanted. So nothing happens instead */
const NOT_AS_WITHOUT = [
  // Everybody would see what is meant to be on a layer
  "drawGroup(options).layer",
  "ResetFormAction.fields",
  "SubmitFormAction.fields",
];

/** Where a number says something, or where nothing looks at the option because the call does not use it */
const SILENT_NUMBERS = [
  // Only the ends of the line have one
  ...["addLineAnnotation(options).fill", "addPolyLineAnnotation(options).fill"],
  // The file has no `currentColor`
  "drawSvg(options).color",
  // Its server is asked only if the document has a signature
  "extendSignatures(options).timestamp",
  // As in `fillForm()`
  "addTextField(options).value",
  // Only lists have one
  ...["addTag(tag).numbering", "TagDetails.numbering"],
  // As in all documents without tags
  ...["TableCell.tag", "TableColumn.tag"],
];

/** They tell something anyway: they are for that, or the signature of the file cannot be trusted */
const TELLS = [
  ...["extendSignatures(options)", "reportError(options)", "reportWarning(options)"],
  "timestampPdf(options)",
];

/** Only Kradat makes these, and callers give them back */
const RESULTS = [...["ResolvedStyle", "ShapedGlyph", "TextFragment", "TextLayout", "TextLine"]];

/** Where an empty text is a text like all others, by the name of the option */
const TEXTS = [
  ...["alt", "author", "contact", "contents", "creator", "description", "label", "language"],
  ...["location", "name", "outcome", "password", "prefix", "producer", "reason", "subject"],
  ...["text", "title", "value"],
];

interface Outcome {
  warnings: string[];
  error?: unknown;
  /** Why the document cannot be saved afterwards. That is too late to find what was wrong */
  damage?: unknown;
  /** The file that the call makes, without what differs each time */
  file: string;
}

async function attempt(call: Call, change: Change): Promise<Outcome> {
  warnings = [];
  // Documents and comments say when they were made, and a second can end between two of them
  setSystemTime(new Date(1_700_000_000_000));

  try {
    const pdf = createPdf();
    const page = addPage(pdf);
    const made = await call(page, pdf, change);

    try {
      const file = made instanceof Uint8Array ? made : savePdf(pdf);

      return { warnings, file: textOf(file).replace(/\/ID ?\[.*?\]/s, "") };
    } catch (damage) {
      return { warnings, damage, file: "" };
    }
  } catch (error) {
    return { warnings, error, file: "" };
  } finally {
    setSystemTime();
  }
}

/** Leave out a member of an object, or give it another value. */
const without =
  (name: string): Change =>
  value =>
    Object.fromEntries(Object.entries(value).filter(([key]) => key !== name)) as typeof value;
const having =
  (name: string, given: unknown): Change =>
  value => ({ ...value, [name]: given });

const TYPES = readTypes();

/** An object that callers can give, and what it has */
interface Given {
  name: string;
  /** One for each object that it can be */
  alternatives: Members[];
}

type Members = Array<{ name: string; type: string; isOptional: boolean }>;

const namesOf = (members: Members): string => members.map(({ name }) => name).join(", ");
const nameOf = (type: string, members: Members): string => {
  // Such as `Destination & { url?: undefined }`, which is a `Destination`
  const name = type.replace(/ & \{ \w+\?: undefined;? \}$/, "");

  return /^\w+$|^Omit</.test(name) ? name : `{ ${namesOf(members)} }`;
};

/** Everything with members that the parameters of functions take. */
function givenObjects(): { parameters: Given[]; parts: Given[] } {
  const { functions, types } = TYPES;
  const parameters = new Map<string, Members[]>();
  const parts = new Map<string, Members[]>();

  /** What an object can have. There are several for `Point & ({ radius: number } | …)` */
  const objectsOf = (type: string): Members[] | undefined => {
    if (/^\W*$/.test(type)) {
      return undefined;
    }

    const found = types.get(type);

    if (found?.kind === "type" && split(found.type, "&").length > 1) {
      return objectsOf(found.type);
    }

    const parts = split(type, "&");

    if (parts.length === 1) {
      const members = types.membersOf(type);

      return (
        members && [
          members.flatMap(({ name, type, isOptional }) =>
            type === undefined ? [] : [{ name, type, isOptional }],
          ),
        ]
      );
    }

    let all: Members[] = [[]];

    for (const part of parts) {
      const inside = part.replace(/^\((.*)\)$/s, "$1");
      const alias = types.get(inside);
      const several = alternativesOf(alias?.kind === "type" ? alias.type : inside).map(
        alternative => objectsOf(alternative.type),
      );

      if (several.includes(undefined)) {
        return undefined;
      }

      all = all.flatMap(members => several.flatMap(more => more!.map(own => [...members, ...own])));
    }

    return all;
  };

  const addPart = (name: string, members: Members): void => {
    const known = parts.get(name) ?? [];

    if (!known.some(all => namesOf(all) === namesOf(members))) {
      parts.set(name, [...known, members]);
    }
  };

  const visit = (code: string, add: typeof addPart): void => {
    for (const { type } of alternativesOf(code.replace(/ = \{\}$/, ""))) {
      const [, list] = /^(?:readonly )?(.*)\[\]$/s.exec(type) ?? [];
      const [, wrapped] =
        /^(?:ReadonlyArray|Readonly|Partial)<(?!Record)(.*)>$/s.exec(type) ??
        /^\((.*)\)$/s.exec(type) ??
        [];
      const inside = list ?? wrapped;
      const found = types.get(type);
      const objects = inside === undefined ? objectsOf(type) : undefined;

      if (inside !== undefined) {
        visit(inside, addPart);
      } else if (objects) {
        // What has only methods is made by code, and not from data
        for (const members of objects.filter(all => all.length > 0)) {
          const name = nameOf(type, members);
          const isNew = !parts.has(name);

          add(name, members);

          if (isNew) {
            members.forEach(member => visit(member.type, addPart));
          }
        }
      } else if (found?.kind === "type") {
        visit(found.type, add);
      }
    }
  };

  for (const [i, { name, signature }] of functions.entries()) {
    // Behind several ways to call a function, there is the one for all of them, which nobody sees
    if (functions[i - 1]?.name === name && functions[i + 1]?.name !== name) {
      continue;
    }

    for (const parameter of signature!.parameters) {
      const key = `${name}(${parameter.name})`;

      visit(parameter.type, (_, members) => {
        parameters.set(key, [...(parameters.get(key) ?? []), members]);
      });
    }
  }

  return {
    parameters: [...parameters].map(([name, alternatives]) => ({ name, alternatives })),
    parts: [...parts].map(([name, alternatives]) => ({ name, alternatives })),
  };
}

/** Whether something of this type can be this as well, such as `null`, any `string` or `a word` of several. */
const allows = (code: string, kind: string): boolean =>
  alternativesOf(code).some(({ type }) => {
    const found = TYPES.types.get(type);

    return (
      type === kind ||
      (kind === "a word" && type.startsWith('"')) ||
      (kind === "a record" && /^(?:Readonly<)?Record</.test(type)) ||
      (found?.kind === "type" && allows(found.type, kind))
    );
  });

/** Whether it can be any text, or one of several words. Those are checked where they are used. */
const isText = (code: string): boolean => {
  // Such as `TextOptions["align"]`
  const [, owner, member] = /^(\w+)\["(\w+)"\]$/.exec(code) ?? [];
  const type =
    (owner && TYPES.types.membersOf(owner)?.find(({ name }) => name === member)?.type) || code;

  // Most documents have no tags, and take no notice of any
  return ["string", "a word", "`#${string}`", "(string & Record<never, never>)", "PdfTag"].some(
    kind => allows(type, kind),
  );
};

/**
 * Whether a number has to be a mistake, such as `NaN` from a calculation with something that is missing. As true or
 * false, each number is one of them in JavaScript. Most documents have no tags, and take no notice of any
 */
const isNumberTold = (type: string): boolean =>
  !["boolean", "true", "false", "PdfTag"].some(kind => allows(type, kind));

const isList = (code: string): boolean =>
  alternativesOf(code).some(({ type }) => {
    const found = TYPES.types.get(type);

    return (
      /^(?:readonly )?[^=]*\[\]$|^ReadonlyArray<|^Iterable</s.test(type) ||
      (found?.kind === "type" && isList(found.type))
    );
  });

const { NODE_ENV } = process.env;
const { warn } = console;
let warnings: string[] = [];

beforeEach(() => {
  console.warn = (text: string) => warnings.push(text);
  process.env.NODE_ENV = "production";
});

afterEach(() => {
  console.warn = warn;
  process.env.NODE_ENV = NODE_ENV;
});

describe("what is no value", () => {
  const { parameters, parts } = givenObjects();
  const emptyTexts = new Set<string>();

  // Something new belongs to one of the lists
  it("is tried for all that callers can give", () => {
    expect(Object.keys(PARAMETERS).toSorted()).toEqual(
      parameters.map(({ name }) => name).toSorted(),
    );
    expect([...Object.keys(PARTS), ...RESULTS].toSorted()).toEqual(
      parts.map(({ name }) => name).toSorted(),
    );
  });

  const alone = TYPES.functions.flatMap(({ name, signature }) =>
    // Nothing is called like what cannot be, so there is nothing to find for it
    /^get|^getXmpProperties$/.test(name)
      ? []
      : signature!.parameters
          .filter(
            ({ name, type }) =>
              name !== "options" &&
              (["string", "number", "a word", "a record"].some(kind => allows(type, kind)) ||
                isList(type)),
          )
          .map(parameter => `${name}(${parameter.name})`),
  );

  it("is tried for all that stands alone", () => {
    expect(Object.keys(ALONE).toSorted()).toEqual([...new Set(alone)].toSorted());
  });

  for (const [name, call] of Object.entries(ALONE)) {
    it(`is not silent for ${name}`, async () => {
      const { error, warnings } = await attempt(
        (page, pdf) => call(null as never, page, pdf),
        value => value,
      );

      expect(error === undefined || error instanceof PdfError ? undefined : error).toBeUndefined();
      expect(error !== undefined || warnings.length > 0).toBe(true);
    });
  }

  for (const { name, alternatives } of [...parameters, ...parts]) {
    const calls = [PARAMETERS[name] ?? PARTS[name] ?? []].flat();
    const members = alternatives.flat();

    if (calls.length === 0) {
      continue;
    }

    it(`is not silent for ${name}`, async () => {
      const problems: string[] = [];
      const tried = new Set<string>();

      for (const call of calls) {
        let own: string[] = [];
        const usual = await attempt(call, value => {
          own = Object.keys(value);

          return value;
        });

        if (!TELLS.includes(name)) {
          expect([usual.error, usual.damage, usual.warnings]).toEqual([undefined, undefined, []]);
        }

        // The object that this call has, if there can be different ones
        const needed = (all: Members) => all.filter(({ isOptional }) => !isOptional);
        const [possible] = alternatives
          .filter(all => needed(all).every(({ name }) => own.includes(name)))
          .toSorted((a, b) => needed(b).length - needed(a).length);

        for (const { name: member, type, isOptional } of possible ?? []) {
          tried.add(member);

          const left = isOptional ? await attempt(call, without(member)) : undefined;

          for (const wrong of [
            ...[null, ""],
            // As from a form or an address: "false" is true, and "20" + 5 is "205"
            ...(isText(type) ? [] : ["false", "5"]),
            ...(isOptional ? [] : [undefined]),
            ...(isList(type) ? [[null]] : []),
            ...(isNumberTold(type) ? [NaN, 5] : []),
          ]) {
            if (
              allows(type, String(wrong)) ||
              (wrong === 5 && allows(type, "number")) ||
              (wrong === undefined && name === "PdfPlugin")
            ) {
              continue;
            }

            const { error, damage, warnings, file } = await attempt(call, having(member, wrong));
            const about = `${member}: ${Number.isNaN(wrong) ? "NaN" : JSON.stringify(wrong)}`;

            if (damage !== undefined) {
              problems.push(`${about} cannot be saved: ${String(damage)}`);
            } else if (error !== undefined && !(error instanceof PdfError)) {
              problems.push(`${about} is ${String(error)}`);
            } else if (
              String(error) === String(usual.error) &&
              warnings.length <= usual.warnings.length
            ) {
              if (wrong === "" && allows(type, "string")) {
                emptyTexts.add(member);
              } else if (wrong !== 5 || !SILENT_NUMBERS.includes(`${name}.${member}`)) {
                problems.push(`${about} is silent`);
              }
            } else if (Array.isArray(wrong) || typeof wrong === "number") {
              // The others that are in the list count. Without a place, a drawing is left out, and a number can be
              // written as a text
              continue;
            } else if (
              isOptional &&
              (error !== undefined) !== STOPS.includes(name) &&
              // Nobody would see in time that the value of a field is not there
              !(
                /^(?:addCheckbox\(options|updateField\(changes)\)$/.test(name) && member === "value"
              )
            ) {
              problems.push(error ? `${about} stops production` : `${about} does not stop`);
            } else if (
              left &&
              !error &&
              file !== left.file &&
              !NOT_AS_WITHOUT.includes(`${name}.${member}`)
            ) {
              problems.push(`${about} is not as without it`);
            }
          }
        }
      }

      expect(problems).toEqual([]);
      expect([...tried].toSorted()).toEqual(
        [...new Set(members.map(({ name }) => name))].toSorted(),
      );
    });
  }

  it("is not an empty text where a text belongs", () => {
    expect([...emptyTexts].toSorted()).toEqual(TEXTS);
  });
});
