/**
 * PDF/A, the standard for documents that are kept for years (ISO 19005). They have everything in
 * them that is needed to show them, and nothing that could look different later.
 *
 * Most of it is about what a file must not have. Kradat adds what is only missing, and refuses to
 * save what it cannot put right without changing what people see. The numbers in comments are those
 * of part 3. Part 2 is the same, except for the attachments.
 */

import { textOfName } from "../fonts/glyph-names";
import { type PdfFont, readFont, type ShownGlyph } from "../fonts/read-font";
import { writeToUnicode } from "../fonts/to-unicode";
import { clearInterpolate, readContent } from "../graphics/read-content";
import { srgbProfile } from "../graphics/srgb";
import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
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
import type { PdfInfo } from "./info";
import { contentStreams, joinContent, pageResources } from "./page-content";
import type { PageEntry } from "./page-tree";

/** Standards that Kradat can follow. All text can be copied and searched, which the "u" is for */
export type PdfStandard = "PDF/A-2u" | "PDF/A-3u";

const PARTS: Record<PdfStandard, string> = { "PDF/A-2u": "2", "PDF/A-3u": "3" };

const PART = { name: "pdfaid:part", kind: "text" } as const;
const LEVEL = { name: "pdfaid:conformance", kind: "text" } as const;
const INTENT = "GTS_PDFA1";

/** What a file says that it follows, such as `PDF/A-1b`. */
export function claimedStandard(info: PdfInfo): string | undefined {
  const part = info.getXmp(PART);

  return part && `PDF/A-${part}${(info.getXmp(LEVEL) ?? "").toLowerCase()}`;
}

/** Say that a document follows a standard, or that it follows none. */
export function claimStandard(info: PdfInfo, standard: PdfStandard | undefined): void {
  if (standard !== undefined && !(standard in PARTS)) {
    throw new PdfError(
      "invalid-use",
      `Kradat can make ${Object.keys(PARTS).join(" and ")}, not ${standard}`,
    );
  }

  if (standard === undefined && claimedStandard(info) === undefined) {
    return;
  }

  info.changeXmp(xmp => {
    xmp.set(PART, standard && [PARTS[standard]]);
    xmp.set(LEVEL, standard && ["U"]);
  });
}

export interface CheckedDocument {
  objects: ObjectStore;
  catalog: PdfDict;
  info: PdfInfo;
  pages: readonly PageEntry[];
  /** Whether a file is a PDF/A document itself */
  isArchive: (file: Uint8Array) => boolean;
}

/**
 * Add what the standard asks for, and look for what it does not allow.
 *
 * Throws a `PdfError` that lists all of that.
 */
export function followStandard(
  document: CheckedDocument,
  standard: PdfStandard,
  others: readonly string[],
): void {
  const problems = [...others, ...new Checker(document, standard).check()];

  if (problems.length > 0) {
    const more = problems.length - MAX_LISTED;

    throw new PdfError(
      "standard",
      [
        `The document cannot be ${standard}:`,
        ...problems.slice(0, MAX_LISTED).map(problem => `- ${problem}`),
        ...(more > 0 ? [`- and ${more} more`] : []),
      ].join("\n"),
    );
  }
}

const MAX_LISTED = 20;

/** All operators of ISO 32000-1, annex A. Others are not allowed, even between `BX` and `EX` (6.2.2) */
const OPERATORS = new Set(
  (
    "b B b* B* BDC BI BMC BT BX c cm CS cs d d0 d1 Do DP EMC ET EX f F f* G g gs h i j J K k l m M MP n " +
    "q Q re RG rg ri s S SC sc SCN scn sh T* Tc Td TD Tf Tj TJ TL Tm Tr Ts Tw Tz v w W W* y ' \""
  ).split(" "),
);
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
const MAX_INTEGER = 2 ** 31 - 1;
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

class Checker {
  private readonly problems = new Set<string>();
  /** What is being looked at, for the messages */
  private place = "The document";
  /** Content that was looked at already: forms, patterns, and the glyphs of fonts */
  private readonly visited = new Set<PdfDict>();
  private readonly fonts = new Map<PdfDict, UsedFont>();
  /** The kind of color that the output intent tells the meaning of */
  private readonly device: string | undefined;

  constructor(
    private readonly document: CheckedDocument,
    private readonly standard: PdfStandard,
  ) {
    this.device = addOutputIntent(document);

    if (!this.device) {
      this.report("its output intents do not agree, or have a color profile of the wrong kind");
    }
  }

  check(): string[] {
    const { pages } = this.document;

    this.checkCatalog();
    this.checkMetadata();
    this.checkLayers();

    for (const [i, page] of pages.entries()) {
      this.place = `Page ${i + 1}`;
      this.checkPage(page);
    }

    this.place = "The document";
    this.completeTexts();

    if (pages.length === 0) {
      this.report("it has no pages");
    }

    this.checkObjects();

    return [...this.problems];
  }

  private report(problem: string): void {
    this.problems.add(`${this.place}: ${problem}`);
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
      this.report("it asks for something that not every viewer has");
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
    this.document.info.changeXmp(xmp => {
      for (const name of xmp.describeOthers()) {
        this.report(`its metadata has ${name}, and does not say what that is`);
      }
    });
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
        this.report("some layers are shown on the screen, but not printed, or the other way");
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
        this.report(`it has a text of more than ${MAX_STRING} bytes`);
      } else if (Number.isInteger(value) && Math.abs(Number(value)) > MAX_INTEGER) {
        this.report(`it has a number that is too large, ${Number(value)}`);
      } else if (value instanceof PdfName && nameBytes(value).length > MAX_NAME) {
        this.report(`it has a name of more than ${MAX_NAME} bytes`);
      }
    }
  }

  private checkStream(stream: PdfStream): void {
    const { dict } = stream;

    if (dict.has("F") || dict.has("FFilter")) {
      this.report("some of it is in another file");
    }

    // 6.1.7.2 allows all filters but this one, whose patents had not ended yet
    if ([dict.get("Filter")].flat().some(filter => isName(filter, "LZWDecode"))) {
      stream.setData(decodeStream(stream).data);
    }
  }

  private checkDict(dict: PdfDict): void {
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
      this.report("it does something by itself, such as when a page is opened");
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

  /** 6.8 */
  private checkAttachment(dict: PdfDict): void {
    const { objects, catalog, isArchive } = this.document;
    const files = dict.dict("EF")!;
    const file = files.stream("UF") ?? files.stream("F");
    const name = dict.string("UF") ?? dict.string("F") ?? PdfString.ofText("file");

    if (this.standard === "PDF/A-2u" && !(file && isArchive(decodeStream(file).data))) {
      this.report(`the attachment ${name.text} is not PDF/A. Only PDF/A-3u allows other files`);
    }

    dict.set("F", dict.raw("F") ?? name);
    dict.set("UF", dict.raw("UF") ?? name);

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
        this.report(`it is ${sides.join(" × ")} points large. Each side can have 3 to 14400`);
      }
    }

    if (dict.has("PresSteps")) {
      this.report("it has steps of a presentation");
    }

    this.checkGroup(dict, resources);
    this.visitStreams(contentStreams(dict), resources);

    for (const item of dict.array("Annots") ?? []) {
      const annotation = toDict(item);

      if (annotation) {
        this.checkAnnotation(annotation);
      }
    }
  }

  /** 6.3 */
  private checkAnnotation(dict: PdfDict): void {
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

    const states = look instanceof PdfDict ? look.entries().map(([, state]) => state) : [look];

    for (const state of states) {
      this.visitForm(deref(state), new PdfDict());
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

    if (dict.has("OPI") || dict.has("PS") || dict.has("Ref") || dict.name("Subtype2") === "PS") {
      this.report("a part of it is in another file, or in PostScript");
    }

    // Old files have forms that use what the page has, which is not allowed (6.2.2)
    if (!dict.has("Resources")) {
      dict.set("Resources", outer);
    }

    const resources = dict.dict("Resources") ?? new PdfDict();

    this.checkGroup(dict, resources);
    this.visitStreams([form], resources);
  }

  /** The colors that things are mixed in when they shine through each other (11.6.6) */
  private checkGroup(dict: PdfDict, resources: PdfDict): void {
    this.checkColors(dict.dict("Group")?.get("CS"), resources);
  }

  /** Look at streams that are one content together, and write those anew that have to change. */
  private visitStreams(streams: readonly PdfStream[], resources: PdfDict): void {
    const parts = streams.map(stream => decodeStream(stream).data);
    const content = joinContent(parts);

    if (!this.visit(content, resources)) {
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
  private visit(content: Uint8Array, resources: PdfDict): boolean {
    let isChanged = false;
    let state: TextState = { font: undefined, isVisible: true };
    const saved: TextState[] = [];
    const named = (kind: string, value: PdfValue | undefined): PdfValue | undefined =>
      value instanceof PdfName ? resources.dict(kind)?.get(value.text) : undefined;

    readContent(content, (operator, operands, start) => {
      const [first] = operands;

      switch (operator) {
        case "q":
          saved.push({ ...state });

          if (saved.length > MAX_NESTING) {
            this.report(`its groups are more than ${MAX_NESTING} levels deep`);
          }

          break;
        case "Q":
          state = saved.pop() ?? state;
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
          this.checkText(state, [first], resources);
          break;
        case '"':
          this.checkText(state, [operands[2]], resources);
          break;
        case "TJ":
          this.checkText(state, Array.isArray(first) ? first : [], resources);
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
              this.report(`it has an image that is compressed with ${filter.text}`);
            }
          }

          break;
        case "ri":
          this.checkIntent(first);
          break;
        default:
          if (!OPERATORS.has(operator)) {
            this.report(`its content has an unknown operator, ${operator.slice(0, 20)}`);
          }
      }
    });

    return isChanged;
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
      this.report("it changes how a printer makes its colors");
    }

    for (const mode of [dict.get("BM")].flat()) {
      if (mode instanceof PdfName && !BLEND_MODES.has(mode.text)) {
        this.report(`it has an unknown blend mode, ${mode.text}`);
      }
    }

    this.checkIntent(dict.get("RI"));
    this.visitForm(dict.dict("SMask")?.get("G"), new PdfDict());

    return toDict(dict.array("Font")?.[0]);
  }

  private checkIntent(intent: PdfValue | undefined): void {
    if (intent instanceof PdfName && !INTENTS.has(intent.text)) {
      this.report(`it has an unknown way to change colors, ${intent.text}`);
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
    if (!dict || this.visited.has(dict)) {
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

      if (kind && kind !== this.device && !resources.dict("ColorSpace")?.has(`Default${kind}`)) {
        this.report(`it has colors in ${kind}, but the colors of the document are ${this.device}`);
      }
    } else if (Array.isArray(space) && depth < 8) {
      const [family] = space.map(deref);

      // What an index, an ink or a pattern without colors is made from
      if (isName(family, "Indexed") || isName(family, "Pattern")) {
        this.checkColors(space[1], resources, depth + 1);
      } else if (isName(family, "Separation") || isName(family, "DeviceN")) {
        this.checkColors(space[2], resources, depth + 1);
      }
    }
  }

  // ─── Text ──────────────────────────────────────────────────────────────────

  /** 6.2.11 */
  private checkText(
    { font: dict, isVisible }: TextState,
    items: readonly PdfValue[],
    resources: PdfDict,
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
      this.report(
        `${nameOf(font)} is not in the file. Draw the text with one that Font.load() gives`,
      );
    } else if (isVisible && !isDrawing && !font.file) {
      this.report(`${nameOf(font)} is damaged`);
    } else if (isVisible && !isDrawing && !hasUsualEncoding(dict)) {
      this.report(`${nameOf(font)} says in an unusual way which letters its codes are`);
    }

    for (const { bytes } of strings) {
      for (const glyph of font.glyphs(bytes)) {
        this.checkGlyph(used, glyph, isVisible);
      }
    }
  }

  /** The glyphs of a font that the file draws itself (9.6.5) */
  private checkGlyphs(font: PdfDict, resources: PdfDict): void {
    for (const [, glyph] of font.dict("CharProcs")?.entries() ?? []) {
      const stream = deref(glyph);

      if (stream instanceof PdfStream) {
        this.visitStreams([stream], font.dict("Resources") ?? resources);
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
        this.report(`${nameOf(font)} does not say which letters its glyphs are`);
      } else if (!isTold) {
        used.isIncomplete = true;
      }
    }

    if (!isVisible || !font.file || visible.has(code)) {
      return;
    }

    visible.add(code);

    if (!font.shows(code, size)) {
      this.report(`${nameOf(font)} does not have all letters that are drawn with it`);
    } else if (!font.vertical && Math.abs(font.widthInFile(code)! - glyph.advance) > 1) {
      this.report(`${nameOf(font)} has other widths than the file says`);
    }
  }

  /** Say what the text is for fonts where only the font file does that (6.2.11.7.2) */
  private completeTexts(): void {
    for (const [dict, { texts, isIncomplete }] of this.fonts) {
      if (isIncomplete) {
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
