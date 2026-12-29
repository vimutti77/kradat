/** Makes what the layers show a part of the pages, and removes what they hide (ISO 32000-1, 8.11). */

import { ContentWriter } from "../graphics/content";
import { Matrix } from "../graphics/matrix";
import { isLayerHidden, nameOf } from "../graphics/walk-content";
import { decodeStream } from "../syntax/filters";
import {
  deref,
  isName,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfStream,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { ContentEditor, spacingOf } from "../text/edit-content";
import type { PdfDocument } from "./document";
import type { PdfPage } from "./page";
import { markOf, pageContent, pageResources } from "./page-content";
import type { PageTree } from "./page-tree";
import { usedResources } from "./used-resources";

type IsHidden = (layer: PdfRef) => boolean;

export function flattenLayers(pdf: PdfDocument, tree: PageTree): void {
  const { catalog, context, form, layers, pages } = pdf;
  const { objects, tags } = context;

  if (!catalog.has("OCProperties")) {
    return;
  }

  context.settle();

  const all = [...layers];
  const hidden = new Set(all.filter(({ visible }) => !visible).map(({ ref }) => ref));
  const isHidden: IsHidden = layer => hidden.has(layer);
  const flattener = new LayerFlattener(isHidden);
  const isGone = (item: PdfDict): boolean => isLayerHidden(item.raw("OC"), isHidden);

  tree.divideResources();
  form.leave(isGone);

  for (const page of pages) {
    removeAnnotations(page, isGone);
    flattener.flattenPage(page);
  }

  if (tags) {
    flattener.tellTags((owner, marks) => tags.lose(owner, marks));
  }

  // Actions can still name them
  for (const { ref } of all) {
    objects.remove(ref);
  }

  catalog.delete("OCProperties");
  context.revision++;
  context.isCleaned = true;
}

function removeAnnotations(page: PdfPage, isGone: (item: PdfDict) => boolean): void {
  const { annotations, context, dict } = page;

  for (const annotation of [...annotations].filter(item => isGone(item.dict))) {
    annotation.remove();
  }

  const items = dict.array("Annots") ?? [];
  // Places of fields that are at others as well, and the windows of comments
  const left = items.filter(item => {
    const annotation = toDict(item);
    const stays = !annotation || !isGone(annotation);

    if (!stays) {
      context.tags?.lose(annotation, "all");
    }

    annotation?.delete("OC");

    return stays;
  });

  if (left.length < items.length) {
    dict.set("Annots", left.length > 0 ? left : undefined);
  }
}

class LayerFlattener {
  /** Objects that are drawn somewhere, and have no layers anymore */
  private readonly shown = new Set<PdfStream>();
  /** Objects that were taken out somewhere */
  private readonly lost = new Set<PdfStream>();
  /** The numbers of parts with tags that were taken out of a page or an object */
  private readonly lostMarks = new Map<PdfDict, ReadonlySet<number>>();

  constructor(private readonly isHidden: IsHidden) {}

  flattenPage(page: PdfPage): void {
    const { dict, entry } = page;
    const resources = pageResources(entry);

    if (hasLayers(resources)) {
      const content = this.edit(pageContent(dict), resources, dict);

      page.replaceContent(content, usedResources(content, resources));
    }

    this.flattenObjects(pageResources(entry));

    for (const annotation of (dict.array("Annots") ?? []).map(toDict)) {
      for (const look of annotation?.dict("AP")?.entries() ?? []) {
        const state = deref(look[1]);

        // One drawing, or one for each state (12.5.5)
        for (const stream of state instanceof PdfDict
          ? state.entries().map(([, s]) => s)
          : [state]) {
          this.flattenObject(deref(stream), new PdfDict());
        }
      }
    }
  }

  /** Say which parts with tags are gone. */
  tellTags(tell: (owner: PdfDict, marks: ReadonlySet<number> | "all") => void): void {
    this.lostMarks.forEach((marks, owner) => tell(owner, marks));

    // The set grows while going through it, with what is drawn only in objects that are gone
    for (const { dict } of this.lost) {
      for (const [, item] of dict.dict("Resources")?.dict("XObject")?.entries() ?? []) {
        const inner = deref(item);

        if (inner instanceof PdfStream) {
          this.lost.add(inner);
        }
      }
    }

    for (const object of this.lost) {
      if (!this.shown.has(object)) {
        tell(object.dict, "all");
      }
    }
  }

  private flattenObject(object: PdfValue | undefined, outer: PdfDict): void {
    if (!(object instanceof PdfStream) || this.shown.has(object)) {
      return;
    }

    const { dict } = object;

    this.shown.add(object);
    dict.delete("OC");

    if (dict.name("Subtype") === "Image") {
      // Other versions of it, for example for printing, can be in layers as well (8.9.5.4)
      dict.delete("Alternates");

      return;
    }

    const own = dict.dict("Resources");
    const resources = own ?? outer;

    if (hasLayers(resources)) {
      const content = this.edit(decodeStream(object).data, resources, dict);

      object.setData(content);

      if (own) {
        dict.set("Resources", usedResources(content, own));
      }
    }

    this.flattenObjects(dict.dict("Resources") ?? outer);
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
  }

  private edit(content: Uint8Array, resources: PdfDict, owner: PdfDict): Uint8Array {
    const editor = new LayerEditor({
      resources,
      ...{ width: 0, height: 0, matrix: Matrix.identity },
      isHidden: this.isHidden,
    });
    const result = editor.edit(content, resources, Matrix.identity);

    if (editor.lostMarks.size > 0) {
      this.lostMarks.set(owner, editor.lostMarks);
    }

    editor.lostObjects.forEach(object => this.lost.add(object));

    return result;
  }
}

const isLayer = (value: PdfValue | undefined): boolean =>
  ["OCG", "OCMD"].includes(toDict(value)?.name("Type") ?? "");

/** Whether content with these resources can have layers. */
const hasLayers = (resources: PdfDict): boolean =>
  (resources.dict("Properties")?.entries() ?? []).some(([, value]) => isLayer(value)) ||
  (resources.dict("XObject")?.entries() ?? []).some(([, value]) => toDict(value)?.has("OC"));

/** What a hidden layer has of some content, up to its end */
interface Section {
  /** Where each `q` in it is */
  readonly saves: number[];
  /** Where a text in it begins, and what it sets for texts that come after it */
  text?: { start: number; settings: Uint8Array[] };
}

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
  /** Objects that are not drawn anymore */
  readonly lostObjects = new Set<PdfStream>();
  private readonly openMarks: OpenMark[] = [];
  private section: Section | undefined;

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
    } else if (this.section) {
      this.hide(this.section, operator, operands, ...place);
    } else {
      this.keepVisible(operator, operands, ...place);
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
    const isKept = !this.isHidden && !(isName(tag, "OC") && isLayer(properties));

    if (isKept) {
      this.keep(operator, start, end);
    }

    if (this.isHidden) {
      this.section ??= { saves: [] };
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
      const object = objectOf(operands, resources);

      if (object && isLayerHidden(object.dict.raw("OC"), this.options.isHidden)) {
        this.lostObjects.add(object);
        this.tellMark(false, true);

        return;
      }
    } else if (kind !== "text" || operator === '"') {
      // Where texts are does not matter if they stay
      super.run(operator, operands, resources, start, end);
    }

    if (kind === "text" || kind === "paint" || ["Do", "sh", "BI"].includes(operator)) {
      this.tellMark(true, false);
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
    const { out } = this;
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

    switch (operator) {
      case "Do": {
        const object = objectOf(operands, resources);

        if (object) {
          this.lostObjects.add(object);
        }

        return;
      }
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
        section.text = { start: out.length, settings: [] };
        break;
      case "ET":
        section.text = undefined;

        // Where the text was does not matter anymore, but fonts and colors stay
        if (text) {
          out.cut(text.start);
          text.settings.forEach(setting => out.raw("\n").raw(setting));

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

const objectOf = ([name]: PdfValue[], resources: PdfDict): PdfStream | undefined =>
  resources.dict("XObject")?.stream(nameOf(name));
