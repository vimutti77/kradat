/**
 * Tries every option that takes certain words with one that it does not know. They come from data and
 * from apps without TypeScript, and most of them got into the file, or stopped what people use.
 */

import { checkSignatures, extendSignatures, readP12, sign } from "@kradat/sign";
import { drawSvg } from "@kradat/svg";
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import {
  addAttachment,
  addBookmark,
  addButton,
  addCheckbox,
  addFieldPlace,
  addLineAnnotation,
  addMarkup,
  addPage,
  addPolyLineAnnotation,
  addRadioGroup,
  addTag,
  addTextField,
  createPdf,
  drawGroup,
  drawImage,
  drawPath,
  drawRectangle,
  drawTable,
  drawText,
  flattenLayers,
  getStandardFont,
  loadPdf,
  type PdfDocument,
  PdfError,
  type PdfPage,
  protectPdf,
  readImages,
  redact,
  saveImage,
  savePdf,
  saveSignedPdf,
  setButtonAction,
  setFieldStyle,
  setFormFonts,
} from "kradat";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { deflateSync } from "node:zlib";

import {
  alternativesOf,
  type Declaration,
  readDeclarations,
  Types,
} from "../../../scripts/site/declarations.ts";
import { makePng } from "./make-image";

const WRONG = "no such word";
const AT = { x: 10, y: 20 };
const SIZE = { width: 30, height: 40 };
const BOX = { ...AT, ...SIZE };
const POINTS = { from: { x: 0, y: 0 }, to: { x: 9, y: 9 } };
const PICTURE = makePng({
  ...{ width: 1, height: 1, bits: 8, type: 0, data: deflateSync(new Uint8Array(2)) },
});
const LINK = [{ text: "a", link: { url: "https://example.com" } }];
const SIGNED = readFileSync("packages/sign/fixtures/sha1.pdf");

type Try = (page: PdfPage, pdf: PdfDocument, word: never) => unknown;

/** The page of a document in which tags are looked at */
const taggedPage = (): PdfPage => addPage(createPdf({ tagged: true }));

/** Production goes on without them */
const GOES_ON: Record<string, Try | Record<string, Try>> = {
  "PageLabels.style": (_, pdf, style) => {
    pdf.pageLabels = [{ from: 0, style }];
  },
  "AddPageOptions.size": (_, pdf, size) => addPage(pdf, { size }),
  "AddAttachmentOptions.relationship": (_, pdf, relationship) =>
    addAttachment(pdf, { name: "a", data: new Uint8Array(1) }, { relationship }),
  "CellStyle.align": {
    "of a cell": (page, _, align) =>
      drawTable(page, { rows: [[{ text: "a", align }]], ...AT }, SIZE),
    "of a column": (page, _, align) =>
      drawTable(page, { rows: [["a"], ["b"]], ...AT }, { ...SIZE, columns: [{ align }] }),
  },
  "CellStyle.verticalAlign": {
    "of a cell": (page, _, verticalAlign) =>
      drawTable(page, { rows: [[{ text: "a", verticalAlign }]], ...AT }, SIZE),
    "of a table": (page, _, verticalAlign) =>
      drawTable(page, { rows: [["a"], ["b"]], ...AT }, { ...SIZE, verticalAlign }),
  },
  "AddCheckboxOptions.mark": (page, pdf, mark) =>
    addCheckbox(pdf, { name: "a", page, ...BOX }, { mark }),
  "CreatePdfOptions.linkStyle": (_, _pdf, linkStyle) =>
    drawText(addPage(createPdf({ linkStyle })), { text: LINK, ...AT }, SIZE),
  "Destination.fit": {
    "of a link": (page, _, fit) =>
      drawText(page, { text: [{ text: "a", link: { page, fit } }], x: 0, y: 0 }),
    "of a bookmark": (page, pdf, fit) => addBookmark(pdf, "a", { page, fit }),
  },
  "DrawOptions.blend": {
    "of a drawing": (page, _, blend) => drawRectangle(page, BOX, { blend }),
    "of a group": (page, _, blend) => drawGroup(page, { blend }, () => drawRectangle(page, BOX)),
    "of a group that is mixed": (page, _, blend) =>
      drawGroup(page, { blend, opacity: 0.5 }, () => drawRectangle(page, BOX)),
  },
  "FieldStyle.align": {
    "of a new field": (page, pdf, align) =>
      addTextField(pdf, { name: "a", page, ...BOX }, { align }),
    "of a field": (page, pdf, align) =>
      setFieldStyle(addTextField(pdf, { name: "a", page, ...BOX }), { align }),
  },
  "FieldStyle.font": {
    "of a new field": (page, pdf, font) => addTextField(pdf, { name: "a", page, ...BOX }, { font }),
    "of a field": (page, pdf, font) =>
      setFieldStyle(addTextField(pdf, { name: "a", page, ...BOX }), { font }),
    "of a form": (_, pdf, font) => setFormFonts(pdf, [font]),
  },
  "AddFieldPlaceOptions.align": (page, pdf, align) =>
    addFieldPlace(
      addTextField(pdf, { name: "a", page, ...BOX }, { value: "a" }),
      { page, ...BOX },
      { align },
    ),
  "AddFieldPlaceOptions.size": (page, pdf, size) =>
    addFieldPlace(
      addTextField(pdf, { name: "a", page, ...BOX }, { value: "a" }),
      { page, ...BOX },
      { size },
    ),
  "FieldStyle.size": (page, pdf, size) => addTextField(pdf, { name: "a", page, ...BOX }, { size }),
  "DrawGroupOptions.clipRule": (page, _, clipRule) =>
    drawGroup(page, { clip: BOX, clipRule }, () => drawRectangle(page, BOX)),
  "SaveImageOptions.attachColorProfile": (page, pdf, attachColorProfile) => {
    drawImage(page, { image: PICTURE, ...AT }, SIZE);

    const [image] = readImages(loadPdf(savePdf(pdf)).pages[0]);

    return saveImage(image, { attachColorProfile });
  },
  "AddMarkupOptions.style": (page, _, style) => addMarkup(page, BOX, { style }),
  "DrawPathOptions.fillRule": (page, _, fillRule) =>
    drawPath(page, "M 0 0 H 9 V 9 Z", { fillRule }),
  "PdfDocument.direction": (_, pdf, word) => {
    pdf.direction = word;
  },
  "PictureOptions.fit": {
    "of an image": (page, _, fit) => drawImage(page, { image: PICTURE, ...AT }, { ...SIZE, fit }),
    "of an SVG": (page, _, fit) => drawSvg(page, { svg: "<svg/>", ...AT }, { ...SIZE, fit }),
  },
  "LineAnnotationOptions.end": (page, _, end) => addLineAnnotation(page, POINTS, { end }),
  "LineAnnotationOptions.start": (page, _, start) =>
    addPolyLineAnnotation(page, [POINTS.from, POINTS.to], { start }),
  "RadialGradient.to": (page, _, to) =>
    drawRectangle(page, BOX, { fill: { radial: ["#fff", "#000"], to } }),
  "AddRadioGroupOptions.mark": (page, pdf, mark) =>
    addRadioGroup(pdf, { name: "a", options: [{ page, ...BOX, value: "1" }] }, { mark }),
  "RedactOptions.align": (page, _, align) => redact(page, BOX, { text: "a", align }),
  "RedactOptions.font": (page, _, font) => redact(page, BOX, { text: "a", font }),
  "RedactOptions.size": (page, _, size) => redact(page, BOX, { text: "a", size }),
  "StrokeOptions.cap": {
    "of a shape": (page, _, cap) => drawRectangle(page, BOX, { stroke: "#000", cap }),
    "of letters": (page, _, cap) =>
      drawText(page, { text: "a", x: 0, y: 0 }, { outline: { stroke: "#000", cap } }),
  },
  "StrokeOptions.join": (page, _, join) => drawRectangle(page, BOX, { stroke: "#000", join }),
  "SubmitFormAction.format": (page, pdf, format) =>
    addButton(
      pdf,
      { name: "a", page, ...BOX },
      { action: { type: "SubmitForm", url: "https://example.com", format } },
    ),
  "SubmitFormAction.type": {
    "of a new button": (page, pdf, type) =>
      addButton(pdf, { name: "a", page, ...BOX }, { action: { type, url: "https://example.com" } }),
    "of a button": (page, pdf, type) =>
      setButtonAction(addButton(pdf, { name: "a", page, ...BOX }), { type }),
  },
  "DrawSvgOptions.font": (page, _, font) =>
    drawSvg(
      page,
      { svg: "<svg width='9' height='9'><text>a</text></svg>", ...AT },
      { ...SIZE, font },
    ),
  "DrawTableOptions.tag": (_, _pdf, tag) =>
    drawTable(taggedPage(), { rows: [["a"]], ...AT }, { ...SIZE, tag }),
  "TableCell.tag": (_, _pdf, tag) =>
    drawTable(taggedPage(), { rows: [[{ text: "a", tag }]], ...AT }, SIZE),
  "TableColumn.tag": (_, _pdf, tag) =>
    drawTable(taggedPage(), { rows: [["a"]], ...AT }, { ...SIZE, columns: [{ tag }] }),
  "TagDetails.name": (_, _pdf, name) =>
    drawText(taggedPage(), { text: "a", ...AT }, { tag: { name } }),
  "TagDetails.numbering": (_, _pdf, numbering) =>
    drawGroup(taggedPage(), { tag: { name: "L", numbering } }, () => {}),
  "TagDetails.scope": (_, _pdf, scope) => {
    const table = addTag(createPdf({ tagged: true }).tags, "Table");

    addTag(addTag(table, "TR"), { name: "TH", scope });
  },
  "TaggedOptions.tag": (_, _pdf, tag) => drawText(taggedPage(), { text: "a", ...AT }, { tag }),
  "TextOptions.align": (page, _, align) =>
    drawText(page, { text: "a b", ...AT }, { ...SIZE, align }),
  "DrawTableOptions.lines": (page, _, lines) =>
    drawTable(page, { rows: [["a"], ["b"]], ...AT }, { ...SIZE, lines }),
  "TextOptions.direction": (page, _, direction) =>
    drawText(page, { text: "a b", ...AT }, { ...SIZE, direction }),
  "TextOptions.linkStyle": (page, _, linkStyle) =>
    drawText(page, { text: LINK, ...AT }, { ...SIZE, linkStyle }),
  "TextStyle.font": {
    "of a text": (page, _, font) => drawText(page, { text: "a", x: 0, y: 0 }, { font }),
    "one of several": (page, _, font) =>
      drawText(page, { text: "a", x: 0, y: 0 }, { font: [font, "Courier"] }),
    "of a part": (page, _, font) =>
      drawText(page, { text: ["a", { text: "b", font }], x: 0, y: 0 }),
    "of links": (page, _, font) =>
      drawText(page, { text: LINK, x: 0, y: 0 }, { linkStyle: { font } }),
    "of a table": (page, _, font) =>
      drawTable(page, { rows: [["a"], ["b"]], ...AT }, { ...SIZE, font, head: [["c"]] }),
  },
};

/** Without the word, these are something else, or no call at all */
const NEEDS_WORD = [
  ...["FieldStyle.font of a form", "TextStyle.font one of several"],
  ...["SubmitFormAction.type of a new button", "SubmitFormAction.type of a button"],
];

/** These stop production too: a document would not be protected, or something would be gone for good */
const STOPS: Record<string, Try> = {
  "CheckSignaturesOptions.checkRevocation": (_, _pdf, checkRevocation) =>
    checkSignatures(SIGNED, { checkRevocation }),
  "ProtectPdfOptions.algorithm": (_, pdf, algorithm) => protectPdf(pdf, { algorithm }),
  "ExtendSignaturesOptions.level": (_, _pdf, level) => extendSignatures(SIGNED, [], { level }),
  "FlattenLayersOptions.as": (_, pdf, as) => flattenLayers(pdf, { as }),
  "SignOptions.allowedChanges": async (_, pdf, allowedChanges) =>
    sign(pdf, await signer(), { allowedChanges }),
  "SignOptions.level": async (_, pdf, level) => sign(pdf, await signer(), { level }),
  "SaveSignedPdfOptions.allowedChanges": (_, pdf, allowedChanges) =>
    saveSignedPdf(
      pdf,
      { entries: {}, size: 9, sign: async () => new Uint8Array(9) },
      { allowedChanges },
    ),
  // There is nothing else that it could give
  "getStandardFont(name)": (_, _pdf, name) => getStandardFont(name),
};

/** They have the same check as the type of another action */
const SAME = ["PrintAction.type", "ResetFormAction.type"];

/** Only Kradat chooses the word, and callers read it */
const RESULTS = [
  ...["SignatureCheck.allowedChanges", "SignatureCheck.type", "TimestampCheck.problems"],
  ...["TimestampCheck.revocation", "TimestampCheck.trustProblem"],
];

/** The file that a call makes, without what differs each time */
function fileOf(use: Try, word: string | undefined): string {
  // Documents and comments say when they were made, and a second can end between two of them
  setSystemTime(new Date(0));

  try {
    const pdf = createPdf();

    use(addPage(pdf), pdf, word as never);

    return Buffer.from(savePdf(pdf))
      .toString("latin1")
      .replace(/\/ID ?\[.*?\]/s, "");
  } finally {
    setSystemTime();
  }
}

const signer = () => readP12(readFileSync("packages/sign/fixtures/rsa.p12"), "secret");

/** A statement at the start of a line, with its comment */
const STATEMENT =
  /^(?=\/\*\*|(?:import|export|declare|const|let|function|async|abstract|class|interface|type)\b)/m;

/** All types that callers see, and the properties that they can set. */
function readTypes() {
  const known: Declaration[] = [];
  const others: Declaration[] = [];
  const setters: Array<{ name: string; type: string }> = [];

  for (const folder of readdirSync("packages")) {
    const source = join("packages", folder, "src");

    if (!JSON.parse(readFileSync(join("packages", folder, "package.json"), "utf8")).version) {
      continue;
    }

    const index = readFileSync(join(source, "index.ts"), "utf8");
    /** Where each exported name comes from. Other files can have the same name for something else */
    const homes = new Map(
      [...index.matchAll(/^export (?:type )?\{([^}]*)\}(?: from "([^"]+)")?/gm)].flatMap(
        ([, names, from = "./index"]) =>
          names
            .split(",")
            .map(item => [item.replace("type ", "").trim(), posix.join(from)] as const),
      ),
    );
    const files = readdirSync(source, { recursive: true, encoding: "utf8" })
      .map(file => file.replaceAll("\\", "/"))
      .filter(file => /(?<!\.test|\.generated)\.ts$/.test(file));

    for (const file of files) {
      const home = file.replace(/\.ts$/, "");
      const code = readFileSync(join(source, file), "utf8").replaceAll("\r\n", "\n");

      for (const statement of code.split(STATEMENT)) {
        const [, kind, name] =
          /^export (?:abstract )?(class|interface|type) (\w+)/.exec(statement) ?? [];
        const isKnown = home === "index" || homes.get(name) === home;

        if (kind === "class") {
          for (const [, member, type] of statement.matchAll(/^ {2}set (\w+)\(\w+: ([^)]+)\)/gm)) {
            setters.push(...(isKnown ? [{ name: `${name}.${member}`, type }] : []));
          }
        } else if (/^(?:export )?(?:interface|type) \w/.test(statement)) {
          (isKnown ? known : others).push(...readDeclarations(statement));
        }
      }
    }
  }

  return { known, setters, types: new Types(known, others) };
}

/** All options and properties for which a caller chooses a word. */
function placesOfWords(): string[] {
  const { known, setters, types } = readTypes();
  const places = new Set<string>();
  const seen = new Set<string>();

  const hasWords = (all: string): boolean =>
    alternativesOf(all).some(({ type }) => {
      const [, item] = /^readonly (.*)\[\]$/s.exec(type) ?? [];
      const [, owner, member] = /^(?:NonNullable<)?(\w+)\["(\w+)"\]>?$/.exec(type) ?? [];
      const found = types.get(type);

      return (
        /^"|^keyof typeof /.test(type) ||
        (item !== undefined && hasWords(item.replace(/^\((.*)\)$/s, "$1"))) ||
        (owner !== undefined &&
          types
            .membersOf(owner)
            ?.some(({ name, type = "" }) => name === member && hasWords(type)) === true) ||
        (found?.kind === "type" && hasWords(found.type))
      );
    });

  const visit = (code: string): void => {
    for (const [name] of code.replace(/\/\*.*?\*\/|"[^"]*"/gs, "").matchAll(/\b[A-Z]\w+/g)) {
      const found = types.get(name);

      if (!found || seen.has(name)) {
        continue;
      }

      seen.add(name);
      [found.type, ...found.parents].forEach(visit);

      for (const { name: member, type = "", canChange } of found.members) {
        visit(type);

        if (canChange && hasWords(type)) {
          places.add(`${name}.${member}`);
        }
      }
    }
  };

  known.forEach(({ name }) => visit(name));

  for (const { name, type } of setters) {
    visit(type);

    if (hasWords(type)) {
      places.add(name);
    }
  }

  return [...places].toSorted();
}

const { NODE_ENV } = process.env;
const { warn } = console;
let warnings: string[] = [];

beforeEach(() => {
  warnings = [];
  console.warn = (text: string) => warnings.push(text);
});

afterEach(() => {
  console.warn = warn;
  process.env.NODE_ENV = NODE_ENV;
});

describe("options with words", () => {
  // A new option belongs to one of the lists
  it("are all tried here", () => {
    const tried = [...Object.keys(GOES_ON), ...Object.keys(STOPS)].filter(
      // Not a part of an interface
      name => !name.includes("("),
    );

    expect([...tried, ...SAME, ...RESULTS].toSorted()).toEqual(placesOfWords());
  });

  for (const [name, tries] of Object.entries(GOES_ON)) {
    for (const [about, use] of Object.entries(
      typeof tries === "function" ? { "": tries } : tries,
    )) {
      it(`say in production what is wrong, and go on: ${name} ${about}`, () => {
        process.env.NODE_ENV = "production";

        const pdf = createPdf();

        use(addPage(pdf), pdf, WRONG as never);
        loadPdf(savePdf(pdf));

        expect(warnings.map(text => text.includes(WRONG))).toEqual([true]);
      });

      if (!NEEDS_WORD.includes(`${name} ${about}`)) {
        it(`make the same file as without them: ${name} ${about}`, () => {
          process.env.NODE_ENV = "production";
          expect(fileOf(use, WRONG) === fileOf(use, undefined)).toBe(true);
        });
      }

      it(`are an error during development: ${name} ${about}`, () => {
        process.env.NODE_ENV = "development";

        const pdf = createPdf();
        const page = addPage(pdf);
        let error: unknown;

        try {
          use(page, pdf, WRONG as never);
        } catch (caught) {
          error = caught;
        }

        expect(error).toBeInstanceOf(PdfError);
        expect(String(error)).toContain(WRONG);
      });
    }
  }

  for (const [name, use] of Object.entries(STOPS)) {
    it(`stop production where it would be dangerous: ${name}`, async () => {
      process.env.NODE_ENV = "production";

      const pdf = createPdf();
      const page = addPage(pdf);
      let error: unknown;

      try {
        await use(page, pdf, WRONG as never);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(PdfError);
      expect(String(error)).toContain(WRONG);
      expect(warnings).toEqual([]);
    });
  }
});
