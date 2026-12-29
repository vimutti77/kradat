/** Makes what layers show a part of the pages, and removes what they hide (ISO 32000-1, 8.11). */

import { removeAll } from "../annotations/annotation";
import { ContentWriter } from "../graphics/content";
import { hasLayer, LayerRules, type LayerState } from "../graphics/layer-rules";
import { Matrix } from "../graphics/matrix";
import { WORDS } from "../graphics/tags";
import { nameOf } from "../graphics/walk-content";
import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
import {
  deref,
  isName,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { ContentEditor, spacingOf } from "../text/edit-content";
import { FontCache, type ReadOptions } from "../text/read-glyphs";
import type { PdfDocument } from "./document";
import { eachDict, forgetObjects } from "./forget-objects";
import type { PdfLayer } from "./layers";
import { joinContent, markOf, pageContent, pageResources } from "./page-content";
import { drawnBy, maskOf, usedResources } from "./used-resources";

export interface FlattenLayersOptions {
  /** Only these layers, so that people can still show and hide the others. Defaults to all */
  layers?: readonly PdfLayer[];
  /** Whether what counts is how the layers are on a screen, or in print. Defaults to `"screen"` */
  as?: "screen" | "print";
}

/** Small pictures of pages, which can show what is hidden now */
const THUMBNAILS = { name: "xmp:Thumbnails", kind: "Alt" } as const;

/**
 * Make what the visible layers show a part of the pages, and remove the hidden ones with everything
 * in them: text, pictures, comments and form fields. Nobody can show that again, or find it in the
 * file.
 *
 * @param pdf The document. Say first which of its layers are visible
 *
 * @example
 * pdf.layers.get("Prices")!.visible = false;
 * flattenLayers(pdf);
 */
export function flattenLayers(
  pdf: PdfDocument,
  { layers, as = "screen" }: FlattenLayersOptions = {},
): void {
  const { catalog, context, info, pages } = pdf;
  const { objects, tags, tree } = context;
  const all = [...pdf.layers];
  const states = new Map<PdfRef, boolean>();

  for (const layer of layers ?? all) {
    if (hasLayer(layer, context, ". The others are flattened")) {
      states.set(layer.ref, (as === "print" ? layer.print : undefined) ?? layer.visible);
    }
  }

  // Without a layer, there can still be marks of some that are gone
  if (layers ? states.size === 0 : !catalog.has("OCProperties")) {
    return;
  }

  context.settle();

  const others = new Set(all.map(({ ref }) => ref).filter(ref => !states.has(ref)));
  // What is no layer of the document is always shown
  const stateOf = (layer: PdfRef): boolean | undefined =>
    states.get(layer) ?? (others.has(layer) ? undefined : true);
  const rules = new LayerRules(stateOf);
  const isHidden = (item: PdfDict): boolean => rules.hide(item.raw("OC"));
  const flattener = new LayerFlattener(objects, rules);

  pdf.form.leave(isHidden);

  for (const page of pages) {
    // With the answers to them
    removeAll(
      page,
      [...page.annotations].filter(({ dict }) => isHidden(dict)),
    );
    flattener.flattenPage(page.dict, pageResources(page.entry));
  }

  if (tags) {
    flattener.tellTags((owner, marks) => tags.lose(owner, marks));
  }

  // Not everything is on a page, such as a stamp for later
  for (const number of objects.numbers()) {
    flattener.flattenOther(objects.get(number));
  }

  forgetObjects({ gone: flattener.lostObjects, objects, tree });

  // Programs keep the original in it, with all layers, and open that instead (14.5)
  catalog.delete("PieceInfo");

  if (info.getXmp(THUMBNAILS) !== undefined) {
    info.changeXmp(xmp => xmp.set(THUMBNAILS, undefined));
  }

  if (others.size === 0) {
    catalog.delete("OCProperties");
  } else {
    for (const number of objects.numbers()) {
      forgetInRules(objects.get(number), stateOf);
    }

    forgetInLists(catalog.dict("OCProperties"), states);
  }

  // Actions can still name them
  states.forEach((_, ref) => objects.remove(ref));
  pages.forEach(page => page.restart());
  context.revision++;
  context.isCleaned = true;
}

/** Take layers out of the rules of others that are still there. What is left of them means the same. */
function forgetInRules(value: PdfValue, stateOf: LayerState): void {
  eachDict(value, dict => {
    if (!isName(dict.raw("Type"), "OCMD")) {
      return;
    }

    let isAbout = false;
    const rule = new LayerRules(layer => {
      const state = stateOf(layer);

      isAbout ||= state !== undefined;

      return state;
    }).decide(dict);

    if (!isAbout || typeof rule === "boolean") {
      return;
    }

    if (dict.has("VE")) {
      dict.set("VE", Array.isArray(rule) ? rule : [PdfName.of("And"), rule]);
    }

    // For the older kind, those that decide nothing can just go
    const layers = [dict.raw("OCGs") ?? null].flatMap(item => dict.array("OCGs") ?? item);
    const left = layers.filter(item => item instanceof PdfRef && stateOf(item) === undefined);

    dict.set("OCGs", left.length > 0 ? left : undefined);
  });
}

/** Take layers out of the lists that say how to show the others (8.11.4). */
function forgetInLists(properties: PdfDict | undefined, gone: ReadonlyMap<PdfRef, unknown>): void {
  const forget = (dict: PdfDict | undefined, key: string): void => {
    const list = dict?.array(key);

    if (list) {
      dict?.set(key, withoutLayers(list, gone));
    }
  };

  forget(properties, "OCGs");

  for (const item of [properties?.get("D"), ...(properties?.array("Configs") ?? [])]) {
    const config = toDict(item);

    ["ON", "OFF", "Locked", "Order", "RBGroups"].forEach(key => forget(config, key));
    config?.array("AS")?.forEach(event => forget(toDict(event), "OCGs"));
  }
}

/** Lists can be in each other. In damaged files, that can be any number, or a list in itself */
const MAX_DEPTH = 24;

function withoutLayers(
  list: PdfArray,
  gone: ReadonlyMap<PdfRef, unknown>,
  depth = 0,
  known = new Map<PdfArray, PdfArray>(),
): PdfArray {
  const left: PdfArray = [];
  let isAboveGone = false;

  known.set(list, []);

  for (const item of list) {
    const inner = deref(item);

    if (Array.isArray(inner)) {
      const items =
        known.get(inner) ?? (depth < MAX_DEPTH ? withoutLayers(inner, gone, depth + 1, known) : []);
      const isNamed = deref(items[0]) instanceof PdfString;

      if (isAboveGone && !isNamed) {
        // They were below a layer that is gone, and would get below the one before it
        left.push(...items);
      } else if (items.length > Number(isNamed)) {
        left.push(items);
      }
    } else if (!(item instanceof PdfRef && gone.has(item))) {
      left.push(item);
    }

    isAboveGone = item instanceof PdfRef && gone.has(item);
  }

  known.set(list, left);

  return left;
}

class LayerFlattener {
  /** Objects that are drawn somewhere, and have only layers that can still change */
  private readonly shown = new Set<PdfDict>();
  /** Objects that were taken out somewhere */
  private readonly lost = new Set<PdfDict>();
  /** The numbers of parts with tags that were taken out of a page or an object */
  private readonly lostMarks = new Map<PdfDict, ReadonlySet<number>>();
  /** For all pages, because reading a font takes long */
  private readonly fonts = new FontCache();

  constructor(
    private readonly objects: ObjectStore,
    private readonly rules: LayerRules,
  ) {}

  /** All objects that were taken out somewhere, with what they draw. They can still be shown somewhere else */
  get lostObjects(): Set<PdfDict> {
    return new Set([...this.lost, ...drawnBy(this.lost)]);
  }

  /** Say which parts with tags are gone. */
  tellTags(tell: (owner: PdfDict, marks: ReadonlySet<number> | "all") => void): void {
    this.lostMarks.forEach((marks, owner) => tell(owner, marks));

    for (const object of this.lostObjects) {
      if (!this.shown.has(object)) {
        tell(object, "all");
      }
    }
  }

  flattenPage(page: PdfDict, resources: PdfDict): void {
    // The original for the program that made it, and a small picture (14.5 and 12.3.4)
    page.delete("PieceInfo");
    page.delete("Thumb");

    if (this.hasLayers(resources)) {
      const content = this.edit(pageContent(page), resources, page);

      page
        .set("Contents", this.objects.add(new PdfStream(new PdfDict(), content)))
        .set("Resources", usedResources(content, resources));
    }

    this.flattenObjects(page.dict("Resources") ?? resources);
    this.forgetLayers(page.dict("Resources"));
    this.flattenAnnotations(page);
  }

  /** Do the same for what is on no page. */
  flattenOther(object: PdfValue): void {
    const dict = toDict(object);

    if (dict?.name("Subtype") === "Form" || dict?.has("PatternType")) {
      this.flattenObject(object, new PdfDict());
    } else if (dict?.has("CharProcs")) {
      this.flattenGlyphs(dict, new PdfDict());
    } else if (dict && isName(dict.raw("Type"), "Template")) {
      // A page that scripts can add (12.7.6)
      this.flattenPage(dict, dict.dict("Resources") ?? new PdfDict());
    }
  }

  private flattenAnnotations(page: PdfDict): void {
    const items = page.array("Annots") ?? [];
    // Places of fields that are at others as well, and the windows of comments
    const left = items.filter(item => {
      const annotation = toDict(item);
      const isShown = this.rules.decide(annotation?.raw("OC"));

      if (annotation && isShown === false) {
        this.lost.add(annotation);
      } else if (isShown === true) {
        annotation?.delete("OC");
      }

      return isShown !== false;
    });

    if (left.length < items.length) {
      page.set("Annots", left.length > 0 ? left : undefined);
    }

    for (const annotation of left.map(toDict)) {
      for (const [, look] of annotation?.dict("AP")?.entries() ?? []) {
        const states = deref(look);

        // One drawing, or one for each state (12.5.5)
        for (const stream of states instanceof PdfDict
          ? states.entries().map(([, state]) => state)
          : [look]) {
          this.flattenObject(deref(stream), new PdfDict());
        }
      }
    }
  }

  private flattenObject(object: PdfValue | undefined, outer: PdfDict): void {
    if (!(object instanceof PdfStream) || this.shown.has(object.dict)) {
      return;
    }

    const { dict } = object;
    const isShown = this.rules.decide(dict.raw("OC"));

    if (isShown === false) {
      this.empty(object);

      return;
    }

    this.shown.add(dict);
    dict.delete("PieceInfo");

    if (isShown === true) {
      dict.delete("OC");
    }

    if (dict.name("Subtype") === "Image") {
      // Other versions of it, for example for printing, can be in layers as well (8.9.5.4)
      dict.delete("Alternates");

      return;
    }

    const own = dict.dict("Resources");
    const resources = own ?? outer;

    if (this.hasLayers(resources)) {
      const content = this.edit(decodeStream(object).data, resources, dict);

      object.setData(content);

      if (own) {
        dict.set("Resources", usedResources(content, own));
      }
    }

    // Without a list of its own, it uses one that others go through already
    if (own) {
      this.flattenObjects(dict.dict("Resources") ?? own);
      this.forgetLayers(dict.dict("Resources"));
    }
  }

  /** Leave nothing in an object that is hidden itself, wherever it is, such as in the look of a comment. */
  private empty(object: PdfStream): void {
    const { dict } = object;

    this.lost.add(dict);
    drawnBy([dict]).forEach(part => this.lost.add(part));

    // Damaged files do not always say that it is a drawing
    if (dict.name("Subtype") !== "Image") {
      object.setData(new Uint8Array(0));
      dict.set("Resources", new PdfDict()).delete("OC");
    }
  }

  /** Go through what the content with these resources can draw. */
  private flattenObjects(resources: PdfDict): void {
    for (const [, object] of resources.dict("XObject")?.entries() ?? []) {
      this.flattenObject(deref(object), resources);
    }

    for (const [, pattern] of resources.dict("Pattern")?.entries() ?? []) {
      this.flattenObject(deref(pattern), resources);
    }

    for (const [, state] of resources.dict("ExtGState")?.entries() ?? []) {
      this.flattenObject(toDict(state)?.dict("SMask")?.get("G"), resources);
    }

    for (const [, font] of resources.dict("Font")?.entries() ?? []) {
      this.flattenGlyphs(toDict(font), resources);
    }
  }

  /** The glyphs of a font can be drawings too (9.6.5). */
  private flattenGlyphs(font: PdfDict | undefined, outer: PdfDict): void {
    for (const [, glyph] of font?.dict("CharProcs")?.entries() ?? []) {
      this.flattenObject(deref(glyph), font?.dict("Resources") ?? outer);
    }
  }

  private edit(content: Uint8Array, resources: PdfDict, owner: PdfDict): Uint8Array {
    // An object can take its font and the space between letters from where it is drawn, which can be many
    // places (8.10.1). If it has a hidden text in the middle of a line, the rest of that line can move then
    const editor = new LayerEditor(
      { resources, width: 0, height: 0, matrix: Matrix.identity, fonts: this.fonts },
      this.rules,
    );
    const result = editor.edit(content, resources, Matrix.identity);

    if (editor.lostMarks.size > 0) {
      this.lostMarks.set(owner, editor.lostMarks);
    }

    editor.lostObjects.forEach(object => this.lost.add(object));

    return result;
  }

  /**
   * Take the layers out of a list for which there are no marks anymore. In old files, objects use the
   * list of the page, so they have to be done before that (7.8.3).
   */
  private forgetLayers(resources: PdfDict | undefined): void {
    const properties = resources?.dict("Properties");

    for (const [name, value] of properties?.entries() ?? []) {
      if (this.isLayerThatGoes(value)) {
        properties?.delete(name);
      }
    }

    if (properties?.size === 0) {
      resources?.delete("Properties");
    }
  }

  /** Whether the properties of a mark are a layer, or a rule about layers, that cannot change anymore. */
  private isLayerThatGoes(value: PdfValue): boolean {
    const isShown = this.rules.decide(value);
    const type = toDict(value)?.name("Type");

    // Damaged files do not always say what it is
    return isShown === false || (isShown === true && (type === "OCG" || type === "OCMD"));
  }

  /** Whether content with these resources can have layers that go. */
  private hasLayers(resources: PdfDict): boolean {
    return (
      (resources.dict("Properties")?.entries() ?? []).some(([, value]) =>
        this.isLayerThatGoes(value),
      ) ||
      (resources.dict("XObject")?.entries() ?? []).some(([, value]) => {
        const object = toDict(value);

        return object?.has("OC") && typeof this.rules.decide(object.raw("OC")) === "boolean";
      })
    );
  }
}

interface HiddenText {
  start: number;
  settings: Uint8Array[];
  /** The size of the font that is set in what was kept before it */
  size: number;
  /** The font that something visible after it can need */
  font: Setting | undefined;
}

/** What a hidden layer has of some content, up to its end */
interface Section {
  /** Where each `q` in it is */
  readonly saves: number[];
  /** Where a text in it begins, and what it sets for texts that come after it */
  text?: HiddenText;
}

/** An operator that sets a font, a pattern or a graphics state */
interface Setting {
  source: Uint8Array;
  /** What the graphics state changes, also besides the mask */
  keys: readonly string[];
  /** The size of the font before it. 0 if there was none */
  size: number;
}

/** Operators that set the color of areas, and that of lines (8.6.8) */
const FILLS = new Set(["scn", "sc", "cs", "g", "rg", "k"]);
const STROKES = new Set(["SCN", "SC", "CS", "G", "RG", "K"]);

/** A mark that is open */
interface OpenMark {
  isKept: boolean;
  /** The number of a part that has a tag */
  number: number | undefined;
  /** Whether there is something in it, and whether something was taken out of it */
  isEmpty: boolean;
  isCut: boolean;
}

/** Takes hidden layers out of content, and the marks of the others. */
class LayerEditor extends ContentEditor {
  /** Numbers of parts with tags of which nothing is left */
  readonly lostMarks = new Set<number>();
  /** Objects that are not drawn anymore, and properties with words about them */
  readonly lostObjects = new Set<PdfDict>();
  private readonly openMarks: OpenMark[] = [];
  private section: Section | undefined;
  /**
   * Fonts, patterns and masks that hidden content has set, by the operator, and nothing visible has needed
   * yet. They have its letters and drawings, which should only stay in the file if people see them elsewhere
   */
  private unused = new Map<string, readonly Setting[]>();
  /** The same for each `q` around it */
  private readonly unusedAround: Array<Map<string, readonly Setting[]>> = [];

  constructor(options: ReadOptions, rules: LayerRules) {
    super(options);
    this.layers = rules;
  }

  protected override run(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const place = [resources, start, end] as const;

    if (operator === "BMC" || operator === "BDC") {
      super.run(operator, operands, ...place);
      this.openMark(operator, operands, ...place);
    } else if (operator === "EMC") {
      super.run(operator, operands, ...place);
      this.closeMark(start, end);
    } else {
      this.follow(operator, operands, resources);

      if (this.section) {
        this.hide(this.section, operator, operands, ...place);
      } else {
        this.keepVisible(operator, operands, ...place);
      }
    }
  }

  /** Look if something else takes the place of what hidden content has set. */
  private follow(operator: string, operands: PdfValue[], resources: PdfDict): void {
    const { unused, unusedAround } = this;

    if (operator === "q") {
      unusedAround.push(new Map(unused));
    } else if (operator === "Q") {
      this.unused = unusedAround.pop() ?? unused;
    } else if (FILLS.has(operator)) {
      unused.delete("scn");
    } else if (STROKES.has(operator)) {
      unused.delete("SCN");
    } else if (operator === "gs" && stateOf(operands, resources)?.has("Font")) {
      // It sets the font as well
      unused.delete("Tf");

      if (this.section?.text) {
        this.section.text.font = undefined;
      }
    }
  }

  protected override get keptSize(): number {
    const [waiting] = this.unused.get("Tf") ?? [];

    return waiting ? waiting.size : this.state.font ? super.keptSize : 0;
  }

  protected override moveText(distance: number): void {
    // Without a font, there is no unit to say how far to go
    if (this.keptSize === 0) {
      this.keepUnused(["Tf"]);
    }

    super.moveText(distance);
  }

  /** Wait until something needs what hidden content sets. */
  private setLater(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    source: Uint8Array,
  ): void {
    const state = operator === "gs" ? stateOf(operands, resources) : undefined;
    const keys = (state?.keys() ?? []).filter(key => key !== "Type");
    // A mask can come with something else, such as an opacity, and that still counts
    const before = (this.unused.get(operator) ?? []).filter(setting =>
      setting.keys.some(key => !state?.has(key)),
    );

    this.unused.set(operator, [...before, { source, keys, size: 0 }]);
  }

  /** Something visible needs what hidden content has set. */
  private keepUnused(operators: readonly string[] = ["gs", "scn", "SCN", "Tf"]): void {
    for (const operator of operators) {
      const settings = this.unused.get(operator);

      if (settings) {
        this.keepBeforePath(joinContent(settings.map(({ source }) => source)));
        this.unused.delete(operator);
      }
    }
  }

  private openMark(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const [tag, value] = operands;
    const properties =
      value instanceof PdfName ? resources.dict("Properties")?.raw(value.text) : value;
    const isForGood =
      isName(tag, "OC") &&
      toDict(properties) !== undefined &&
      typeof this.layers.decide(properties) === "boolean";
    const isKept = !this.isHidden && !isForGood;

    if (isKept) {
      this.keep(operator, start, end);
    }

    if (this.isHidden) {
      const dict = toDict(properties);

      this.section ??= { saves: [] };

      if (dict && WORDS.some(key => dict.has(key))) {
        this.lostObjects.add(dict);
      }
    }

    this.openMarks.push({
      isKept,
      number: markOf(operands, resources),
      isEmpty: true,
      isCut: this.isHidden,
    });
  }

  private closeMark(start: number, end: number): void {
    const mark = this.openMarks.pop();

    if (mark?.isKept ?? true) {
      this.keep("EMC", start, end);
    }

    if (mark?.number !== undefined && mark.isEmpty && mark.isCut) {
      this.lostMarks.add(mark.number);
    }

    // What is in it is in those around it as well
    this.tellMark(mark?.isEmpty === false, mark?.isCut === true);

    if (!this.isHidden) {
      this.section = undefined;
    }
  }

  /** Keep in mind that something stays in the innermost mark, or that something was taken out of it. */
  private tellMark(stays: boolean, isCut: boolean): void {
    const mark = this.openMarks.at(-1);

    if (mark) {
      mark.isEmpty &&= !stays;
      mark.isCut ||= isCut;
    }
  }

  private keepVisible(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const kind = this.kindOf(operator);

    if (operator === "Do") {
      const object = objectOf(operator, operands, resources);

      if (object && this.layers.hide(object.raw("OC"))) {
        this.lostObjects.add(object);
        this.tellMark(false, true);

        return;
      }
    } else if (kind !== "text" || operator === '"') {
      // Where texts are does not matter if they stay
      super.run(operator, operands, resources, start, end);
    }

    if (operator === "Tf") {
      this.unused.delete(operator);
    }

    // The order of the two matters
    if (operator === "gs" && this.unused.has(operator)) {
      this.setLater(operator, operands, resources, this.source(start, end));

      return;
    }

    if (kind === "text" || kind === "paint" || ["Do", "sh", "BI"].includes(operator)) {
      this.tellMark(true, false);

      // This one draws nothing, and is there for paths that only cut off others
      if (operator !== "n") {
        this.keepUnused(kind === "text" || operator === "Do" ? undefined : ["gs", "scn", "SCN"]);
      }
    }

    this.keep(operator, start, end);
  }

  /** Leave out what an operator draws, but not what it sets for everything that comes after it. */
  private hide(
    section: Section,
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const { out, keptSize } = this;
    const kind = this.kindOf(operator);
    const { text } = section;

    if (kind === "text") {
      this.dropText(operator, operands, resources, start, end);

      if (operator === '"') {
        text?.settings.push(spacingOf(operands));
      }

      return;
    }

    super.run(operator, operands, resources, start, end);

    const object = objectOf(operator, operands, resources);

    if (object) {
      this.lostObjects.add(object);
    }

    switch (operator) {
      case "Do":
      case "sh":
      case "BI":
      case "MP":
      case "DP":
        return;
      case "q":
        section.saves.push(out.length);
        break;
      case "Q": {
        const save = section.saves.pop();

        // Nothing of what is between the two is left
        if (save !== undefined) {
          out.cut(save);

          return;
        }

        break;
      }
      case "BT":
        section.text = {
          ...{ start: out.length, settings: [], size: keptSize },
          font: this.unused.get("Tf")?.[0],
        };
        break;
      case "ET":
        section.text = undefined;

        // Where the text was does not matter anymore, but fonts and colors stay
        if (text) {
          out.cut(text.start);
          text.settings.forEach(setting => out.raw("\n").raw(setting));

          if (text.font) {
            this.unused.set("Tf", [text.font]);
          }

          return;
        }

        break;
      case "TD":
      case "Td":
      case "Tm":
      case "T*":
        if (operator === "TD") {
          text?.settings.push(new ContentWriter().op("TL", this.state.leading).bytes);
        }

        break;
      default:
        if (operator === "Tf") {
          const font = { source: this.source(start, end), keys: [] };

          this.unused.set(operator, [{ ...font, size: keptSize }]);

          if (text) {
            text.font = { ...font, size: text.size };
          }

          return;
        }

        if (object || this.unused.has(operator)) {
          this.setLater(operator, operands, resources, this.source(start, end));

          return;
        }

        if (kind === "other") {
          text?.settings.push(this.source(start, end));
        }
    }

    if (kind === "paint") {
      this.dropPath();
    } else {
      this.keep(operator, start, end);
    }
  }
}

/** What an operator draws, or draws with: an object, a pattern, or the shape of a mask. */
function objectOf(operator: string, operands: PdfValue[], resources: PdfDict): PdfDict | undefined {
  switch (operator) {
    case "Do":
      return resources.dict("XObject")?.stream(nameOf(operands[0]))?.dict;
    case "scn":
    case "SCN":
      return resources.dict("Pattern")?.stream(nameOf(operands.at(-1)))?.dict;
    case "gs":
      return maskOf(stateOf(operands, resources));
    default:
      return undefined;
  }
}

/** The graphics state that the operator `gs` sets (8.4.5) */
const stateOf = ([name]: PdfValue[], resources: PdfDict): PdfDict | undefined =>
  resources.dict("ExtGState")?.dict(nameOf(name));
