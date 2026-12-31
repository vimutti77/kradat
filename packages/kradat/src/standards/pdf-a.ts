/**
 * PDF/A, the standard for documents that are kept for years (ISO 19005). They have everything in
 * them that is needed to show them, and nothing that could look different later.
 *
 * Most of it is about what a file must not have. This adds what is only missing, and lists
 * what cannot be put right without changing what people see. The numbers in comments are those of
 * part 3. Part 2 is the same, except for the attachments. PDF/UA has the same rules for fonts,
 * layers and attachments (ISO 14289-1, 7.10, 7.11 and 7.21).
 */

import { fileIn, nameIn } from "../annotations/attached-file";
import { loadPdf } from "../document/load";
import { contentStreams, joinContent, pageResources } from "../document/page-content";
import type { PageEntry } from "../document/page-tree";
import type { CheckedDocument } from "../document/standards";
import { textOfName } from "../fonts/glyph-names";
import { type PdfFont, readFont, type ShownGlyph } from "../fonts/read-font";
import { writeToUnicode } from "../fonts/to-unicode";
import { kindOfProfile } from "../graphics/image";
import { clearInterpolate, isOperator, readContent } from "../graphics/read-content";
import { CHAR_CLASS, REGULAR } from "../syntax/chars";
import { decodeStream } from "../syntax/filters";
import { visitNumberTree } from "../syntax/number-tree";
import {
  deref,
  isName,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { checkLanguage } from "./pdf-ua";
import type { Rules } from "./rules";
import { srgbProfile } from "./srgb";

const INTENT = "GTS_PDFA1";

const MAX_NESTING = 28;
const INTENTS = new Set([
  "RelativeColorimetric",
  "AbsoluteColorimetric",
  "Perceptual",
  "Saturation",
]);
const BLEND_MODES = new Set([
  ...["Normal", "Compatible", "Multiply", "Screen", "Overlay", "Darken", "Lighten", "ColorDodge"],
  ...["ColorBurn", "HardLight", "SoftLight", "Difference", "Exclusion", "Hue", "Saturation"],
  ...["Color", "Luminosity"],
]);
/** 6.5.1 */
const FORBIDDEN_ACTIONS = new Set([
  ...["Launch", "Sound", "Movie", "ResetForm", "ImportData", "Hide", "SetOCGState", "Rendition"],
  ...["Trans", "GoTo3DView", "JavaScript", "SetState", "NoOp"],
]);
const ALLOWED_ACTIONS = new Set([
  ...["GoTo", "GoToR", "GoToE", "Thread", "URI", "Named", "SubmitForm"],
]);
const NAMED_ACTIONS = new Set(["NextPage", "PrevPage", "FirstPage", "LastPage"]);
/** 6.3.1 */
const ANNOTATIONS = new Set([
  ...["Text", "Link", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight"],
  ...["Underline", "Squiggly", "StrikeOut", "Stamp", "Caret", "Ink", "Popup", "FileAttachment"],
  ...["Widget", "PrinterMark", "TrapNet", "Watermark", "Redact"],
]);
/** Filters that can compress an image in the content (6.1.10), also by their short names */
const INLINE_FILTERS = new Set([
  ...["ASCIIHexDecode", "ASCII85Decode", "FlateDecode", "RunLengthDecode", "CCITTFaxDecode"],
  ...["DCTDecode", "AHx", "A85", "Fl", "RL", "CCF", "DCT"],
]);
/** Bits of `/F` of an annotation (12.5.3) */
const Flag = { invisible: 1, hidden: 2, print: 4, noView: 32, toggleNoView: 256 };
/** The parts of a page (14.11.2) and how small and large they can be (6.1.13) */
const BOXES = ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"];
const [MIN_SIDE, MAX_SIDE] = [3, 14_400];
const MAX_STRING = 32_767;
const MAX_NAME = 127;
const [MIN_INTEGER, MAX_INTEGER] = [-(2 ** 31), 2 ** 31 - 1];
const MAX_INKS = 32;
/** How many components the colors of each kind of profile have */
const PROFILES: Record<string, number> = { GRAY: 1, "RGB ": 3, "Lab ": 3, CMYK: 4 };
/** Letters that mean something else in each font, such as icons */
const PRIVATE = /[\u{e000}-\u{f8ff}\u{f0000}-\u{ffffd}\u{100000}-\u{10fffd}]/u;
/** Bit of `/Flags` of a font: its codes are glyphs, and not letters (9.8.2) */
const SYMBOLIC = 4;

/** A font, and what is known about the codes that the document shows with it */
interface UsedFont {
  font: PdfFont;
  /** The texts by code, with those that only the font file knows */
  texts: Map<number, string>;
  /** Whether `texts` has some that the font does not say itself */
  isIncomplete: boolean;
  /** Codes that were looked at, as things to see */
  visible: Set<number>;
}

interface TextState {
  font: PdfDict | undefined;
  isVisible: boolean;
}

/** Adds what a standard asks for, and looks for what it does not allow. Tags are in pdf-ua.ts. */
export class ContentChecker {
  private readonly problems = new Set<string>();
  /** What is being looked at, for the messages */
  private place = "The document";
  /** Content that was looked at already: forms, patterns, and the glyphs of fonts */
  private readonly visited = new Set<PdfDict>();
  private readonly fonts = new Map<PdfDict, UsedFont>();
  /** The elements of what pages and forms draw, by the numbers of these (14.7.4.4) */
  private readonly elements = new Map<number, PdfValue>();
  /** The kind of color that the output intent tells the meaning of */
  private readonly device: string | undefined;

  constructor(
    private readonly document: CheckedDocument,
    private readonly rules: Rules,
  ) {
    this.device = rules.archive && addOutputIntent(document);

    if (!this.device) {
      this.reportForArchive(
        "its output intents do not agree, or have a color profile of the wrong kind",
      );
    }

    visitNumberTree(
      document.catalog.dict("StructTreeRoot")?.dict("ParentTree"),
      (number, elements) => this.elements.set(number, elements),
    );
  }

  check(): string[] {
    const { pages } = this.document;

    if (this.rules.archive) {
      this.checkCatalog();
      this.checkMetadata();
    }

    this.checkLayers();

    for (const [i, page] of pages.entries()) {
      this.place = `Page ${i + 1}`;
      this.checkPage(page);
    }

    this.place = "The document";
    this.completeTexts();

    if (pages.length === 0) {
      this.reportForArchive("it has no pages");
    }

    this.checkObjects();

    return [...this.problems];
  }

  private report(problem: string): void {
    this.problems.add(`${this.place}: ${problem}`);
  }

  /** Report what PDF/UA allows. */
  private reportForArchive(problem: string): void {
    if (this.rules.archive) {
      this.report(problem);
    }
  }

  // ─── The document ──────────────────────────────────────────────────────────

  private checkCatalog(): void {
    const { catalog } = this.document;
    const names = catalog.dict("Names");
    const form = catalog.dict("AcroForm");

    if (names?.has("JavaScript")) {
      this.report("it has JavaScript");
    }

    if (names?.has("AlternatePresentations") || catalog.has("Requirements")) {
      this.report("it requires something that not every viewer has");
    }

    if (form?.has("XFA") || catalog.bool("NeedsRendering")) {
      this.report("its form is in the format XFA");
    }

    if (form?.bool("NeedAppearances")) {
      this.report("the look of its form fields is missing");
    }
  }

  /** 6.6.2.3 */
  private checkMetadata(): void {
    for (const name of this.document.describeProperties()) {
      this.report(`its metadata has ${name}, but no description of that property`);
    }
  }

  /** 6.9 */
  private checkLayers(): void {
    const properties = this.document.catalog.dict("OCProperties");

    if (!properties) {
      return;
    }

    const all = properties.array("OCGs") ?? [];
    const names = new Set<string>();
    const configs = [properties.raw("D"), ...(properties.array("Configs") ?? [])]
      .map(toDict)
      .filter(config => config !== undefined);

    for (const [i, config] of configs.entries()) {
      const name = config.text("Name");

      if (!name || names.has(name)) {
        config.set("Name", PdfString.ofText(`${name || "Layers"}${i > 0 ? ` ${i + 1}` : ""}`));
      }

      names.add(config.text("Name")!);

      const order = config.array("Order");
      const listed = new Set(order && flat(order));
      const missing = all.filter(layer => !listed.has(layer));

      if (order && missing.length > 0) {
        config.set("Order", [...order, ...missing]);
      }

      if (config.has("AS")) {
        this.report(
          "some layers are shown on the screen, but not printed, or the other way around",
        );
      }
    }
  }

  /** Everything that can be anywhere in the file. */
  private checkObjects(): void {
    const { objects } = this.document;
    const seen = new Set<PdfRef>();
    const queue: PdfValue[] = [objects.trailer];

    for (let value = queue.pop(); value !== undefined; value = queue.pop()) {
      if (value instanceof PdfRef) {
        if (!seen.has(value)) {
          seen.add(value);
          queue.push(value.value);
        }
      } else if (Array.isArray(value)) {
        queue.push(...value);
      } else if (value instanceof PdfStream) {
        this.checkStream(value);
        queue.push(value.dict);
      } else if (value instanceof PdfDict) {
        this.checkDict(value);
        queue.push(...value.entries().map(([, item]) => item));
      } else if (value instanceof PdfString && value.bytes.length > MAX_STRING) {
        this.reportForArchive(`it has a text of more than ${MAX_STRING} bytes`);
      } else if (
        Number.isInteger(value) &&
        (Number(value) > MAX_INTEGER || Number(value) < MIN_INTEGER)
      ) {
        this.reportForArchive(`it has a number that is too large, ${Number(value)}`);
      } else if (value instanceof PdfName && nameBytes(value).length > MAX_NAME) {
        this.reportForArchive(`it has a name of more than ${MAX_NAME} bytes`);
      }
    }
  }

  private checkStream(stream: PdfStream): void {
    const { dict } = stream;

    if (!this.rules.archive) {
      return;
    }

    if (dict.has("F") || dict.has("FFilter")) {
      this.report("some of it is in another file");
    }

    // 6.1.7.2 allows all filters but this one, whose patents had not ended yet
    if ([dict.get("Filter")].flat().some(filter => isName(filter, "LZWDecode"))) {
      stream.setData(decodeStream(stream).data);
    }
  }

  private checkDict(dict: PdfDict): void {
    if (this.rules.archive) {
      this.checkAction(dict);
    } else if (dict.name("S") === "MCD") {
      this.checkClip(dict);
    }

    if (dict.name("Type") === "FontDescriptor") {
      // They have to be complete, which many are not. Nothing needs them (6.2.11.4.2)
      dict.delete("CIDSet");
      dict.delete("CharSet");
    }

    if (dict.dict("EF")) {
      this.checkAttachment(dict);
    }
  }

  private checkAction(dict: PdfDict): void {
    const action = dict.name("S");

    // Elements of the structure can have any name there, and a parent
    if (action !== undefined && !dict.has("P")) {
      if (
        FORBIDDEN_ACTIONS.has(action) ||
        (dict.name("Type") === "Action" && !ALLOWED_ACTIONS.has(action))
      ) {
        this.report(`it has an action of the type ${action}`);
      } else if (action === "Named" && !NAMED_ACTIONS.has(dict.name("N") ?? "")) {
        this.report(`it has an action with the name ${dict.name("N")}`);
      }
    }

    if (dict.has("AA")) {
      this.report("it has an action that runs by itself, such as when a page is opened");
    }
  }

  /** A video or a sound (ISO 14289-1, 7.18.6.2). PDF/A allows none */
  private checkClip(dict: PdfDict): void {
    // Pairs of a language and a text (ISO 32000-1, 14.9.2.4)
    const words = (dict.array("Alt") ?? []).filter((_, i) => i % 2 === 1).map(deref);

    if (!words.some(text => text instanceof PdfString && text.text.trim() !== "")) {
      this.report("it has a video or a sound without alternative text");
    }

    if (!dict.has("CT")) {
      this.report("it has a video or a sound, but not the type of its file");
    }
  }

  /** 6.8 */
  private checkAttachment(dict: PdfDict): void {
    const { objects, catalog } = this.document;
    const file = fileIn(dict);
    const name = PdfString.ofText(nameIn(dict) || "file");

    for (const key of ["F", "UF"]) {
      if (!dict.text(key)) {
        dict.set(key, name);
      }
    }

    if (!this.rules.archive) {
      return;
    }

    if (this.rules.archive === "2" && !(file && isArchive(decodeStream(file).data))) {
      this.report(`the attachment ${name.text} is not PDF/A. Only PDF/A-3 allows other files`);
    }

    if (file && !/^[-\w+.]+\/[-\w+.]+$/.test(file.dict.name("Subtype") ?? "")) {
      file.dict.set("Subtype", PdfName.of("application/octet-stream"));
    }

    if (!dict.has("AFRelationship")) {
      dict.set("AFRelationship", PdfName.of("Unspecified"));
    }

    const associated = catalog.array("AF") ?? [];

    if (!associated.some(item => toDict(item) === dict)) {
      catalog.set("AF", [...associated, objects.refOf(dict) ?? objects.add(dict)]);
    }
  }

  // ─── Pages ─────────────────────────────────────────────────────────────────

  private checkPage(page: PageEntry): void {
    const { dict, inherited } = page;
    const resources = pageResources(page);

    // It has to be there, and not above in the tree (6.2.2)
    if (!dict.has("Resources")) {
      dict.set("Resources", resources);
    }

    for (const key of BOXES) {
      const box = dict.numbers(key) ?? inherited.numbers(key);
      const sides = box ? [box[2] - box[0], box[3] - box[1]].map(Math.abs) : [];

      if (sides.some(side => !(side >= MIN_SIDE && side <= MAX_SIDE))) {
        this.reportForArchive(
          `it is ${sides.join(" × ")} points large. Each side can have 3 to 14400`,
        );
      }
    }

    if (dict.has("PresSteps")) {
      this.reportForArchive("it has steps of a presentation");
    }

    this.checkGroup(dict, resources);
    this.visitStreams(contentStreams(dict), resources, dict);

    for (const item of dict.array("Annots") ?? []) {
      const annotation = toDict(item);

      if (annotation) {
        this.checkAnnotation(annotation);
      }
    }
  }

  /** 6.3 */
  private checkAnnotation(dict: PdfDict): void {
    if (this.rules.archive) {
      this.checkLook(dict);
    }

    const look = dict.dict("AP")?.get("N");
    const states = look instanceof PdfDict ? look.entries().map(([, state]) => state) : [look];

    for (const state of states) {
      this.visitForm(deref(state), new PdfDict());
    }
  }

  private checkLook(dict: PdfDict): void {
    const type = dict.name("Subtype") ?? "";
    const isField = type === "Widget";
    const flags = dict.number("F") ?? 0;

    if (!ANNOTATIONS.has(type)) {
      this.report(`it has a comment of the type ${type}`);
    }

    if (type === "Popup") {
      return;
    }

    if (flags & (Flag.hidden | Flag.noView | Flag.toggleNoView)) {
      this.report(isField ? "it has a hidden form field" : "it has a hidden comment");
    }

    dict.set("F", (flags | Flag.print) & ~Flag.invisible);

    if (isField && (dict.has("A") || dict.has("AA"))) {
      this.report("it has a form field that does something");
    }

    const looks = dict.dict("AP");
    const [left, top, right, bottom] = dict.numbers("Rect") ?? [0, 0, 0, 0];

    if (!looks) {
      if (type === "Link" || (left === right && top === bottom)) {
        return;
      }

      if (isField && valueOf(dict, "FT") === "Sig") {
        // There is nothing to see before someone signs, but that has to be said
        dict.set("AP", new PdfDict({ N: this.emptyLook(right - left, bottom - top) }));
      } else {
        this.report(
          isField ? "it has a form field without a look" : "it has a comment without a look",
        );
      }

      return;
    }

    // Those for when the mouse is above it, or pressed
    looks.delete("R");
    looks.delete("D");

    const look = looks.get("N");
    const isButton = isField && valueOf(dict, "FT") === "Btn";

    if (isButton !== look instanceof PdfDict) {
      this.report(`it has a ${isField ? "form field" : "comment"} with a look of the wrong kind`);
    }
  }

  private emptyLook(width: number, height: number): PdfRef {
    const look = new PdfDict({
      Type: PdfName.of("XObject"),
      Subtype: PdfName.of("Form"),
      BBox: [0, 0, Math.abs(width), Math.abs(height)],
      Resources: new PdfDict(),
    });

    return this.document.objects.add(new PdfStream(look, new Uint8Array(0)));
  }

  // ─── Content ───────────────────────────────────────────────────────────────

  /** Look at a form, a pattern or a soft mask: content with its own resources */
  private visitForm(form: PdfValue | undefined, outer: PdfDict): void {
    if (!(form instanceof PdfStream) || this.visited.has(form.dict)) {
      return;
    }

    const { dict } = form;

    this.visited.add(dict);

    if (dict.has("Ref")) {
      this.report("a part of it is in another file");
    }

    if (dict.has("OPI") || dict.has("PS") || dict.name("Subtype2") === "PS") {
      this.reportForArchive("a part of it is in another file, or in PostScript");
    }

    // Old files have forms that use what the page has, which is not allowed (6.2.2)
    if (!dict.has("Resources")) {
      dict.set("Resources", outer);
    }

    const resources = dict.dict("Resources") ?? new PdfDict();

    this.checkGroup(dict, resources);
    this.visitStreams([form], resources, dict);
  }

  /** The colors that things are mixed in when they shine through each other (11.6.6) */
  private checkGroup(dict: PdfDict, resources: PdfDict): void {
    this.checkColors(dict.dict("Group")?.get("CS"), resources);
  }

  /**
   * Look at streams that are one content together, and write those anew that have to change.
   *
   * @param owner The page or the form that has them
   */
  private visitStreams(streams: readonly PdfStream[], resources: PdfDict, owner: PdfDict): void {
    const parts = streams.map(stream => decodeStream(stream).data);
    const content = joinContent(parts);

    if (!this.visit(content, resources, owner)) {
      return;
    }

    let start = 0;

    for (const [i, part] of parts.entries()) {
      const now = content.slice(start, start + part.length);

      if (part.some((byte, at) => byte !== now[at])) {
        streams[i].setData(now);
      }

      start += part.length + 1;
    }
  }

  /** @returns Whether something in the content was overwritten. Its length stays the same */
  private visit(content: Uint8Array, resources: PdfDict, owner: PdfDict): boolean {
    let isChanged = false;
    let state: TextState = { font: undefined, isVisible: true };
    const saved: TextState[] = [];
    /** Whether the parts that are open say which text they stand for (ISO 32000-1, 14.9.4) */
    const marks: boolean[] = [];
    const show = (items: readonly PdfValue[]): void =>
      this.checkText(state, items, resources, marks.some(Boolean));
    const named = (kind: string, value: PdfValue | undefined): PdfValue | undefined =>
      value instanceof PdfName ? resources.dict(kind)?.get(value.text) : undefined;

    /** Up to where the content has an operator that is not in the standard. None is allowed, even between `BX` and `EX` */
    let unknownUntil = 0;
    const reportOperator = (start: number): void => {
      const length = content.subarray(start).findIndex(byte => CHAR_CLASS[byte] !== REGULAR);
      const word = String.fromCharCode(...content.subarray(start, start + Math.min(length, 20)));

      this.reportForArchive(`its content has an unknown operator, ${word}`);
      unknownUntil = start + length;
    };

    readContent(content, (operator, operands, start, end) => {
      const [first] = operands;

      // Without white space behind it, it is a part of another word, although some viewers find it there
      if (end > unknownUntil && CHAR_CLASS[content[end]] === REGULAR) {
        reportOperator(end - operator.length);
      }

      switch (operator) {
        case "q":
          saved.push({ ...state });

          if (saved.length > MAX_NESTING) {
            this.reportForArchive(`its groups are more than ${MAX_NESTING} levels deep`);
          }

          break;
        case "Q":
          state = saved.pop() ?? state;
          break;
        case "BMC":
        case "BDC": {
          const [, value] = operands;
          const entries = toDict(named("Properties", value) ?? value);

          if (this.rules.tags && entries) {
            checkLanguage(entries, problem => this.report(problem));
          }

          marks.push(
            entries?.has("ActualText") === true || this.isExplained(owner, entries?.number("MCID")),
          );
          break;
        }
        case "EMC":
          marks.pop();
          break;
        case "Tf":
          state.font = toDict(named("Font", first));
          break;
        case "Tr":
          state.isVisible = first !== 3;
          break;
        case "gs":
          state.font = this.checkState(toDict(named("ExtGState", first))) ?? state.font;
          break;
        case "Tj":
        case "'":
          show([first]);
          break;
        case '"':
          show([operands[2]]);
          break;
        case "TJ":
          show(Array.isArray(first) ? first : []);
          break;
        case "rg":
        case "RG":
          this.checkColors(PdfName.of("DeviceRGB"), resources);
          break;
        case "k":
        case "K":
          this.checkColors(PdfName.of("DeviceCMYK"), resources);
          break;
        case "cs":
        case "CS":
          this.checkColors(named("ColorSpace", first) ?? first, resources);
          break;
        case "scn":
        case "SCN":
          this.checkPattern(named("Pattern", operands.at(-1)), resources);
          break;
        case "sh":
          this.checkColors(toDict(named("Shading", first))?.get("ColorSpace"), resources);
          break;
        case "Do":
          this.checkObject(named("XObject", first), resources);
          break;
        case "BI":
          this.checkImage(toDict(first), resources);
          isChanged = clearInterpolate(content, start) || isChanged;

          for (const filter of [toDict(first)?.get("Filter") ?? toDict(first)?.get("F")].flat()) {
            if (filter instanceof PdfName && !INLINE_FILTERS.has(filter.text)) {
              this.reportForArchive(`it has an image that is compressed with ${filter.text}`);
            }
          }

          break;
        case "ri":
          this.checkIntent(first);
          break;
        default:
          if (end > unknownUntil && !isOperator(operator)) {
            reportOperator(end - operator.length);
          }
      }
    });

    return isChanged;
  }

  /** Whether the tag of a part of the content, or one around it, says which text it stands for. */
  private isExplained(owner: PdfDict, id: number | undefined): boolean {
    const elements = deref(this.elements.get(owner.number("StructParents") ?? -1));
    const known = new Set<PdfDict>();
    let element = Array.isArray(elements) ? toDict(elements[id ?? -1]) : undefined;

    while (element && !known.has(element)) {
      if (element.has("ActualText")) {
        return true;
      }

      known.add(element);
      element = element.dict("P");
    }

    return false;
  }

  /** Look at a graphics state (6.2.5). Gives its font, if it has one. */
  private checkState(dict: PdfDict | undefined): PdfDict | undefined {
    if (!dict) {
      return undefined;
    }

    if (isName(dict.raw("TR"), "Identity")) {
      dict.delete("TR");
    }

    const halftone = toDict(dict.raw("HT"));
    const isUsual = halftone === undefined || [1, 5].includes(halftone.number("HalftoneType") ?? 0);

    if (
      ["TR", "HTP"].some(key => dict.has(key)) ||
      (dict.has("TR2") && !isName(dict.get("TR2"), "Default")) ||
      ["HalftoneName", "TransferFunction"].some(key => halftone?.has(key)) ||
      !isUsual
    ) {
      this.reportForArchive("it changes how a printer makes its colors");
    }

    for (const mode of [dict.get("BM")].flat()) {
      if (mode instanceof PdfName && !BLEND_MODES.has(mode.text)) {
        this.reportForArchive(`it has an unknown blend mode, ${mode.text}`);
      }
    }

    this.checkIntent(dict.get("RI"));
    this.visitForm(dict.dict("SMask")?.get("G"), new PdfDict());

    return toDict(dict.array("Font")?.[0]);
  }

  private checkIntent(intent: PdfValue | undefined): void {
    if (intent instanceof PdfName && !INTENTS.has(intent.text)) {
      this.reportForArchive(`it has an unknown rendering intent, ${intent.text}`);
    }
  }

  private checkObject(value: PdfValue | undefined, resources: PdfDict): void {
    const object = deref(value);

    if (!(object instanceof PdfStream)) {
      return;
    }

    if (object.dict.name("Subtype") === "Image") {
      this.checkImage(object.dict, resources);
    } else {
      this.visitForm(object, resources);
    }
  }

  /** 6.2.8 */
  private checkImage(dict: PdfDict | undefined, resources: PdfDict): void {
    if (!dict || !this.rules.archive || this.visited.has(dict)) {
      return;
    }

    this.visited.add(dict);
    // A hint to make it softer, and other versions of the image
    dict.delete("Interpolate");
    dict.delete("Alternates");

    if (dict.has("OPI")) {
      this.report("it has an image that is in another file");
    }

    const space = dict.get("ColorSpace");

    this.checkIntent(dict.get("Intent"));
    this.checkColors(
      (space instanceof PdfName && resources.dict("ColorSpace")?.get(space.text)) || space,
      resources,
    );
    this.checkImage(dict.dict("SMask"), resources);
  }

  private checkPattern(value: PdfValue | undefined, resources: PdfDict): void {
    const pattern = deref(value);

    if (pattern instanceof PdfStream) {
      this.visitForm(pattern, resources);
    } else if (pattern instanceof PdfDict) {
      this.checkColors(pattern.dict("Shading")?.get("ColorSpace"), resources);
      this.checkState(pattern.dict("ExtGState"));
    }
  }

  /** Whether the file says what the colors of a space look like (6.2.4.3). */
  private checkColors(value: PdfValue | undefined, resources: PdfDict, depth = 0): void {
    const space = deref(value);

    if (space instanceof PdfName) {
      const kind = { DeviceRGB: "RGB", DeviceCMYK: "CMYK" }[space.text];

      if (
        this.device &&
        kind &&
        kind !== this.device &&
        !resources.dict("ColorSpace")?.has(`Default${kind}`)
      ) {
        this.report(`it has colors in ${kind}, but the colors of the document are ${this.device}`);
      }
    } else if (Array.isArray(space) && depth < 8) {
      const [family] = space.map(deref);

      // What an index, an ink or a pattern without colors is made from
      if (isName(family, "Indexed") || isName(family, "Pattern")) {
        this.checkColors(space[1], resources, depth + 1);
      } else if (isName(family, "Separation") || isName(family, "DeviceN")) {
        const inks = deref(space[1]);

        if (Array.isArray(inks) && inks.length > MAX_INKS) {
          this.reportForArchive(`it has colors of more than ${MAX_INKS} inks`);
        }

        this.checkColors(space[2], resources, depth + 1);
      } else if (isName(family, "ICCBased")) {
        this.checkProfile(deref(space[1]));
      }
    }
  }

  /** 6.2.4.2 */
  private checkProfile(profile: PdfValue | undefined): void {
    if (!this.rules.archive || !(profile instanceof PdfStream) || this.visited.has(profile.dict)) {
      return;
    }

    this.visited.add(profile.dict);

    const kind = kindOfProfile(decodeStream(profile).data);

    if (!kind || PROFILES[kind] !== profile.dict.number("N")) {
      this.report("it has a color profile that is damaged, or that is for other colors");
    }
  }

  // ─── Text ──────────────────────────────────────────────────────────────────

  /** 6.2.11 */
  private checkText(
    { font: dict, isVisible }: TextState,
    items: readonly PdfValue[],
    resources: PdfDict,
    isExplained: boolean,
  ): void {
    const strings = items.map(deref).filter(item => item instanceof PdfString);

    if (!strings.some(({ bytes }) => bytes.length > 0)) {
      return;
    }

    if (!dict) {
      this.report("it has text without a font");

      return;
    }

    const used = this.fonts.get(dict) ?? {
      font: readFont(dict),
      texts: new Map(),
      isIncomplete: false,
      visible: new Set(),
    };
    const { font } = used;
    const isDrawing = dict.name("Subtype") === "Type3";

    if (isDrawing && !this.fonts.has(dict)) {
      this.checkGlyphs(dict, resources);
    }

    this.fonts.set(dict, used);

    if (isVisible && !isDrawing && !hasFile(dict)) {
      this.report(`${nameOf(font)} is not embedded. Draw the text with a font from loadFont()`);
    } else if (isVisible && !isDrawing && !font.file) {
      this.report(`${nameOf(font)} is damaged`);
    } else if (isVisible && !isDrawing && !hasUsualEncoding(dict)) {
      this.report(`${nameOf(font)} has an unusual encoding`);
    }

    for (const { bytes } of strings) {
      for (const glyph of font.glyphs(bytes)) {
        this.checkGlyph(used, glyph, isVisible);

        // 6.2.11.7.3, which is only for the level "a"
        if (
          this.rules.archive &&
          this.rules.tags &&
          !isExplained &&
          PRIVATE.test(glyph.text ?? "")
        ) {
          this.report(
            `${nameOf(font)} has characters from the private use area of Unicode, which have no fixed meaning. PDF/A-${this.rules.archive}u allows them`,
          );
        }
      }
    }
  }

  /** The glyphs of a font that the file draws itself (9.6.5) */
  private checkGlyphs(font: PdfDict, resources: PdfDict): void {
    for (const [, glyph] of font.dict("CharProcs")?.entries() ?? []) {
      const stream = deref(glyph);

      if (stream instanceof PdfStream) {
        this.visitStreams([stream], font.dict("Resources") ?? resources, stream.dict);
      }
    }
  }

  private checkGlyph(used: UsedFont, glyph: ShownGlyph, isVisible: boolean): void {
    const { font, texts, visible } = used;
    const { code, size, text } = glyph;

    if (!texts.has(code)) {
      texts.set(code, text ?? "");

      const isTold = font.tellsText(code, size);
      const usualSize = font.dict.name("Subtype") === "Type0" ? 2 : 1;

      if (!text || /[\0\uFEFF\uFFFE]/.test(text) || (!isTold && size !== usualSize)) {
        this.reportLetters(font);
      } else if (!isTold) {
        used.isIncomplete = true;
      }

      // Also for text that nobody sees (ISO 19005-2, 6.2.11.8). In scans, all of it has one empty glyph
      if (font.file && !font.hasGlyph(code, size)) {
        this.reportGlyphs(font);
      }
    }

    if (!isVisible || !font.file || visible.has(code)) {
      return;
    }

    visible.add(code);

    if (!font.shows(code, size)) {
      this.reportGlyphs(font);
    } else if (!font.vertical && Math.abs(font.widthInFile(code)! - glyph.advance) > 1) {
      this.report(`${nameOf(font)} has other widths in the font file than in the document`);
    }
  }

  private reportGlyphs(font: PdfFont): void {
    this.report(`${nameOf(font)} does not have all letters of the text`);
  }

  /** The level "b" is for files where nobody knows the letters (6.2.11.7.1). */
  private reportLetters(font: PdfFont): void {
    const { archive, letters } = this.rules;

    if (letters) {
      this.report(
        `${nameOf(font)} does not say which letters its glyphs are` +
          (archive ? `. PDF/A-${archive}b allows that` : ""),
      );
    }
  }

  /** Say what the text is for fonts where only the font file does that (6.2.11.7.2) */
  private completeTexts(): void {
    for (const [dict, { texts, isIncomplete }] of this.fonts) {
      // With the level "b", nobody asks for them, and what the file says stays
      if (isIncomplete && this.rules.letters) {
        const map = writeToUnicode(texts, dict.name("Subtype") === "Type0" ? 2 : 1);

        dict.set(
          "ToUnicode",
          this.document.objects.add(new PdfStream(new PdfDict(), new TextEncoder().encode(map))),
        );
      }
    }
  }
}

/**
 * Say what the colors look like, if the file does not do that yet (6.2.3).
 *
 * @returns Their kind, or undefined if what the file has is not allowed
 */
function addOutputIntent({ objects, catalog }: CheckedDocument): string | undefined {
  const intents = catalog.array("OutputIntents") ?? [];
  const known = intents.map(toDict).filter(intent => intent?.stream("DestOutputProfile"));
  const own = known.find(intent => intent?.name("S") === INTENT);
  // All standards that the file follows have to agree on one profile
  let profile = (own ?? known[0])?.raw("DestOutputProfile");

  if (!own) {
    const name = PdfString.ofText(profile ? "Custom" : "sRGB");

    profile ??= objects.add(new PdfStream(new PdfDict({ N: 3 }), srgbProfile()));
    catalog.set("OutputIntents", [
      ...intents,
      new PdfDict({
        Type: PdfName.of("OutputIntent"),
        S: PdfName.of(INTENT),
        OutputConditionIdentifier: name,
        Info: name,
        DestOutputProfile: profile,
      }),
    ]);
  }

  const stream = deref(profile);
  const data = stream instanceof PdfStream ? decodeStream(stream).data : new Uint8Array(0);

  const [kind, space] = [12, 16].map(at =>
    String.fromCharCode(...data.subarray(at, at + 4)).trim(),
  );
  const agree = known.every(intent => deref(intent?.raw("DestOutputProfile")) === stream);

  // A profile of a screen or a printer
  return agree && /^(?:mntr|prtr)$/.test(kind) && /^(?:RGB|CMYK|GRAY)$/.test(space)
    ? space
    : undefined;
}

/** Whether a file says that it is PDF/A of the parts that PDF/A-2 allows as attachments. */
function isArchive(file: Uint8Array): boolean {
  try {
    return loadPdf(file).standards.some(name => /^PDF\/A-[12]/.test(name));
  } catch {
    return false;
  }
}

function hasFile(font: PdfDict): boolean {
  const owner =
    font.name("Subtype") === "Type0" ? toDict(font.array("DescendantFonts")?.[0]) : font;
  const descriptor = owner?.dict("FontDescriptor");
  const isEmbedded = ["FontFile", "FontFile2", "FontFile3"].some(key => descriptor?.stream(key));

  // This is what it means without it (9.7.4.2), but here it has to be there (6.2.11.3.2)
  if (
    isEmbedded &&
    owner?.name("Subtype") === "CIDFontType2" &&
    !owner.stream("CIDToGIDMap") &&
    owner.name("CIDToGIDMap") !== "Identity"
  ) {
    owner.set("CIDToGIDMap", PdfName.of("Identity"));
  }

  return isEmbedded;
}

const nameOf = ({ name }: PdfFont): string => (name ? `the font ${name}` : "a font without a name");

/** Whether all programs find the glyphs of a TrueType font in the same way (6.2.11.6). */
function hasUsualEncoding(font: PdfDict): boolean {
  if (font.name("Subtype") !== "TrueType") {
    return true;
  }

  if ((font.dict("FontDescriptor")?.number("Flags") ?? 0) & SYMBOLIC) {
    return !font.has("Encoding");
  }

  const encoding = font.dict("Encoding");
  const name = encoding ? encoding.name("BaseEncoding") : font.name("Encoding");
  const names = (encoding?.array("Differences") ?? []).map(deref);

  return (
    /^(?:MacRoman|WinAnsi)Encoding$/.test(name ?? "") &&
    names.every(item => !(item instanceof PdfName) || textOfName(item.text) !== undefined)
  );
}

/** The name in an entry of a form field, which can be in one of those above it (12.7.3.2). */
function valueOf(field: PdfDict, key: string, depth = 0): string | undefined {
  const parent = field.dict("Parent");

  return field.name(key) ?? (parent && depth < 32 ? valueOf(parent, key, depth + 1) : undefined);
}

const nameBytes = ({ text }: PdfName): Uint8Array => new TextEncoder().encode(text);

const flat = (order: readonly PdfValue[], depth = 0): PdfValue[] =>
  order.flatMap(item => (Array.isArray(item) && depth < 32 ? flat(item, depth + 1) : [item]));
