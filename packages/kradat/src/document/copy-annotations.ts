/** Copies what lies on pages from one document to another, with the form fields. */

import { actionsIn } from "../annotations/actions";
import { readDefaultAppearance, writeDefaultAppearance } from "../annotations/default-appearance";
import { getStandardFont } from "../fonts/font";
import { changeForm, drawCopied } from "../forms/draw-field";
import { nameOfFont } from "../forms/field-fonts";
import { separate } from "../forms/field-place";
import { type AnyField, toField } from "../forms/fields";
import { type Form, type Lookup, lookupOf, nodesAt, placesOf } from "../forms/form";
import {
  chainOf,
  dictsIn,
  type FieldNode,
  type FormObjects,
  keepPlaces,
  nameOf,
  valueIn,
} from "../forms/form-objects";
import { mergeFields } from "../forms/merge-fields";
import type { ObjectCopier } from "../syntax/copy";
import { deref, PdfDict, PdfName, PdfRef, PdfString, type PdfValue } from "../syntax/values";
import { copyCalculations, namesFor } from "./copy-calculations";
import type { FreeNames } from "./free-names";
import { SameFields } from "./same-fields";

/** A page that was copied. The same one can be copied several times */
export interface PageCopy {
  from: PdfDict;
  dict: PdfDict;
  ref: PdfRef;
  /** Copies everything but the annotations. What happens when the page opens can refer to those, so they come first */
  copyRest: () => void;
}

export interface Renamed {
  readonly from: string;
  readonly to: string;
}

/** What is not the same for the copies of fields */
interface CopiedFields {
  renamed: Renamed[];
  /** The names of fields that viewers calculated before, and do not anymore */
  uncalculated: string[];
}

interface AnnotationCopy {
  from: PdfDict;
  dict: PdfDict;
  ref: PdfRef;
  page: PageCopy;
}

interface CopyOptions {
  source: Form;
  target: Form;
  copier: ObjectCopier;
  /** Whether fields with the same name become one */
  mergeFields: boolean;
  /** Gives names to the fields that are new in the target */
  names: FreeNames;
}

/**
 * Copy the annotations of pages. Every copy of a page gets its own.
 *
 * Gives the fields that had to get another name, because the target has some with theirs, and the
 * names of those that viewers do not calculate anymore.
 */
export function copyAnnotations(
  copies: readonly PageCopy[],
  options: CopyOptions,
  isComplete: boolean,
): CopiedFields {
  const { source } = options;

  if (options.mergeFields && source === options.target) {
    const pages = new Set(copies.map(({ from }) => from));

    // Before anything is copied, because this changes what there is to copy
    for (const node of source.nodes) {
      if (node.widgets.some(widget => pages.has(source.objects.pageOf(widget)?.dict ?? widget))) {
        separate(source, node);
      }
    }
  }

  // All of them are read for all pages. And a document that gets its own pages once more has more fields after
  // each round
  const fixed =
    isComplete || source === options.target ? lookupOf(source.objects.nodes()) : undefined;
  const all: CopiedFields = { renamed: [], uncalculated: [] };

  // Each copy of a page has fields of its own
  for (let left = copies; left.length > 0;) {
    const seen = new Set<PdfDict>();
    const round = left.filter(({ from }) => !seen.has(from) && seen.add(from));
    const isFirst = left === copies;
    const taken = new Set(round);

    left = left.filter(copy => !taken.has(copy));

    const places = round.flatMap(({ from }) => dictsIn(from.array("Annots")));
    const copier = new AnnotationCopier(options, fixed ?? source.lookupFor(places));
    const { renamed, uncalculated } = copier.copy(round, isComplete && isFirst);

    all.renamed.push(...renamed);
    all.uncalculated.push(...uncalculated);
  }

  return all;
}

class AnnotationCopier {
  private readonly annotations = new Map<PdfDict, AnnotationCopy>();
  private readonly fields = new Map<PdfDict, PdfDict>();
  /** Copies that have nothing above them, by their originals */
  private readonly tops = new Map<PdfDict, PdfDict>();
  /** What an object in the target was in the source */
  private readonly originals = new Map<PdfValue, PdfDict>();
  /** Those that are below a field that was there before, and their copies */
  private readonly below = new Map<PdfDict, PdfDict>();
  private readonly source: FormObjects;
  private readonly target: Form;
  private readonly copier: ObjectCopier;

  constructor(
    private readonly options: CopyOptions,
    /** Finds the fields of the source, also those that stay there */
    private readonly lookup: Lookup,
  ) {
    this.source = options.source.objects;
    this.target = options.target;
    this.copier = options.copier;
  }

  copy(pages: readonly PageCopy[], isComplete: boolean): CopiedFields {
    const { lookup, source, target } = this;

    // First give everything its place, because annotations can refer to each other
    for (const page of pages) {
      const list = (page.from.array("Annots") ?? []).flatMap(item => {
        const from = deref(item);

        return from instanceof PdfDict ? [this.place(from, page)] : [];
      });

      page.dict.set("Annots", list.length > 0 ? list : undefined);
    }

    for (const page of pages) {
      page.copyRest();
    }

    const onPages = nodesAt(lookup, [...this.annotations.keys()]);
    const isOnPages = new Set(onPages);
    const used = isComplete
      ? lookup.nodes.filter(
          node =>
            isOnPages.has(node) ||
            // A field that is on no page, and only there to keep a value
            !node.widgets.some(widget => source.pageOf(widget)),
        )
      : onPages;
    const same = this.options.mergeFields
      ? new SameFields({
          source: this.options.source,
          target,
          nodes: used,
          all: lookup.nodes,
          byName: lookup.byName,
        })
      : undefined;
    const others = used.filter(node => !same?.merged.has(node));

    for (const [node, field] of same?.merged ?? []) {
      this.lead(node, field);
    }

    for (const node of others) {
      this.fieldFor(node.chain, chain => same?.groupFor(node, chain));
    }

    for (const { from, dict, page } of this.annotations.values()) {
      this.fill(from, dict);
      dict.set("P", page.ref);
    }

    // Before the warnings about them
    this.rename();

    for (const { chain, widgets } of others) {
      const field = this.fields.get(chain[0])!;

      for (const widget of widgets) {
        const copy = this.annotations.get(widget);

        if (copy && widget !== chain[0]) {
          this.putBelow(copy.dict, copy.ref, field);
        }
      }

      // Other pages can have more of them
      keepPlaces(
        // In its own document, the first field still has its name and its value
        { name: nameOf(chainOf(field)), chain: chainOf(field) },
        widgets,
        widget => this.annotations.get(widget)?.dict,
        target.objects.context,
        "because the chosen button is on a page that was not copied",
      );
    }

    if (this.fields.size > 0) {
      this.finishForm(others);
    }

    for (const [node, field] of same?.merged ?? []) {
      this.merge(node, field);
      this.fields.set(node.chain[0], field.dict);
    }

    return this.finishNames(used, pages);
  }

  /** Let what leads to a field, or to those above it, lead to the one that it becomes. */
  private lead({ chain }: FieldNode, { node }: AnyField): void {
    const others = chainOf(separate(this.target, node));

    for (const [i, from] of chain.entries()) {
      if (others[i] && !this.annotations.has(from)) {
        this.assign(from, this.copier.to.refOf(others[i]));
      }
    }
  }

  private assign(from: PdfDict, ref: PdfRef | undefined): void {
    const old = this.copier.from.refOf(from);

    if (old && ref) {
      this.copier.assign(old, ref);
      this.originals.set(ref, from);
    }
  }

  /** Put the places of a field below another one. */
  private merge(node: FieldNode, field: AnyField): void {
    const { source, target } = this;
    const places = node.widgets.flatMap(widget => this.annotations.get(widget) ?? []);

    changeForm(target);

    for (const { from, dict } of places) {
      dict.delete("DA");
      dict.delete("Q");
      const chain = from === node.chain[0] ? node.chain : [from, ...node.chain];

      this.keepLook(chain, [dict, ...field.node.chain]);
      this.keepFont(dict);
      this.keepDefault(chain, [dict, ...field.node.chain]);
    }

    mergeFields(field, toField(this.options.source, node), places, !source.isLeftToViewer, value =>
      this.copier.copy(value),
    );
  }

  private place(from: PdfDict, page: PageCopy): PdfRef {
    const known = this.annotations.get(from);

    // Some files have one on several pages, such as a field that is the same on all of them
    if (known) {
      return known.ref;
    }

    const dict = new PdfDict();
    const ref = this.copier.to.add(dict);

    this.annotations.set(from, { from, dict, ref, page });
    this.assign(from, ref);

    return ref;
  }

  /**
   * The copy of a field, below copies of the ones above it.
   *
   * @param groupFor A field of the target that it can be below instead
   */
  private fieldFor(
    [from, ...above]: readonly PdfDict[],
    groupFor: (chain: readonly PdfDict[]) => PdfDict | undefined,
  ): PdfDict {
    const known = this.fields.get(from);

    if (known) {
      return known;
    }

    const annotation = this.annotations.get(from);
    const dict = annotation?.dict ?? new PdfDict();
    const ref = annotation?.ref ?? this.copier.to.add(dict);

    this.fields.set(from, dict);
    this.assign(from, ref);

    const group = above.length > 0 ? groupFor(above) : undefined;
    const parent = group ?? (above.length > 0 ? this.fieldFor(above, groupFor) : undefined);

    if (!annotation) {
      this.fill(from, dict);
    }

    if (parent) {
      this.putBelow(dict, ref, parent);
    }

    if (group) {
      this.assign(above[0], this.copier.to.refOf(group));
      this.below.set(from, dict);
    } else if (!parent) {
      this.tops.set(from, dict);
    }

    return dict;
  }

  private fill(from: PdfDict, dict: PdfDict): void {
    const isField = from.name("Subtype") === "Widget" || this.fields.has(from);

    for (const [key, value] of from.entries()) {
      // The tags get other numbers, and the fields their order anew
      if (key !== "StructParent" && !(isField && (key === "Parent" || key === "Kids"))) {
        dict.set(key, this.copier.copy(value));
      }
    }

    if (from.name("FT") === "Sig") {
      // It was for the other document, and is broken in this one
      dict.delete("V");
    }
  }

  private putBelow(dict: PdfDict, ref: PdfRef, parent: PdfDict | undefined): void {
    if (parent) {
      dict.set("Parent", this.copier.to.refOf(parent));
      parent.set("Kids", [...(parent.array("Kids") ?? []), ref]);
    }
  }

  /** Give the fields other names if the target has some with theirs. */
  private rename(): void {
    for (const top of this.tops.values()) {
      const from = top.text("T") ?? "";
      const to = this.options.names.take(from);

      if (to !== from) {
        top.set("T", PdfString.ofText(to));
      }
    }
  }

  private finishForm(nodes: readonly FieldNode[]): void {
    const { source, target, copier } = this;
    const { dict: old, isLeftToViewer } = source;
    const isFirst = target.objects.dict === undefined;

    // It does not know the fields that are added now
    target.objects.dropXfa();

    if (!isLeftToViewer) {
      // Otherwise the viewer would draw them as well
      changeForm(target);
    }

    const form = target.objects.require();

    for (const [from, copy] of [...this.tops, ...this.below]) {
      this.keepLook(chainOf(from), chainOf(copy));
    }

    for (const dict of new Set([
      ...this.fields.values(),
      ...nodes.flatMap(({ widgets }) =>
        widgets.flatMap(widget => this.annotations.get(widget)?.dict ?? []),
      ),
    ])) {
      this.keepFont(dict);
    }

    for (const [from, copy] of [...this.tops, ...this.below]) {
      this.keepDefault(chainOf(from), chainOf(copy));
    }

    form.set("Fields", [
      ...(form.array("Fields") ?? []),
      ...[...this.tops.values()].map((top): PdfValue => copier.to.refOf(top) ?? top),
    ]);

    target.changedAll();

    if (isLeftToViewer && isFirst) {
      target.objects.isLeftToViewer = true;
    } else if (isLeftToViewer && !target.isLeftToViewer) {
      drawCopied(target, placesOf(nodes.map(node => this.copyOf(node))));
    }
  }

  /** Let scripts and actions use the names that the fields have now. */
  private finishNames(nodes: readonly FieldNode[], pages: readonly PageCopy[]): CopiedFields {
    const { source, lookup, copier } = this;
    const form = this.target.objects.dict;
    const names = new Map(
      nodes.map(node => [node, nameOf(chainOf(this.fields.get(node.chain[0])!))]),
    );

    this.renameInActions(names, pages);

    const order = form?.array("CO") ?? [];
    const { fields, leftOut } = copyCalculations({
      ...{ source, nodes: lookup.nodes, byName: lookup.byName, names },
      copyOf: dict => this.fields.get(dict) ?? this.annotations.get(dict)?.dict,
      known: new Set(order.map(item => deref(item))),
    });

    if (fields.length > 0) {
      form?.set("CO", [
        ...order,
        ...fields.map((field): PdfValue => copier.to.refOf(field) ?? field),
      ]);
    }

    return {
      renamed: [...names].flatMap(([{ name: from }, to]) => (from === to ? [] : [{ from, to }])),
      uncalculated: leftOut,
    };
  }

  private copyOf({ name, chain, widgets }: FieldNode): FieldNode {
    return {
      name,
      chain: chainOf(this.fields.get(chain[0])!),
      widgets: widgets.flatMap(widget => this.annotations.get(widget)?.dict ?? []),
    };
  }

  /**
   * Buttons name the fields that they send, empty or hide, and pages can do that as well. Without that, they would take
   * others. Each copy of a page gets actions of its own, because it has other names than the next one.
   */
  private renameInActions(names: ReadonlyMap<FieldNode, string>, pages: readonly PageCopy[]): void {
    const tops = new Map([...this.tops].map(([from, copy]) => [from.text("T"), copy.text("T")]));
    const copies = new Map<PdfDict, PdfValue>();
    const rename = (item: PdfValue): PdfValue[] => {
      const original = this.originals.get(item);
      const value = deref(item);
      const name = original
        ? nameOf(chainOf(original))
        : value instanceof PdfString
          ? value.text
          : undefined;

      if (name === undefined) {
        return [item];
      }

      const { copies: found } = namesFor(name, this.lookup.byName, names);

      // An object still leads to the right field, unless what was below it is in two groups now
      if (found.length > (original ? 1 : 0)) {
        return found.map(copy => PdfString.ofText(copy));
      }

      const [top, ...rest] = name.split(".");
      const newTop = original ? undefined : tops.get(top);

      // A field that is not on these pages, below one that has another name now
      return [newTop === undefined ? item : PdfString.ofText([newTop, ...rest].join("."))];
    };
    // A field can have been its only place as well, which is below another one now
    const fieldOf = (item: PdfValue): PdfValue => {
      const original = this.originals.get(item);
      const field = original && this.fields.get(original);

      return (field && this.copier.to.refOf(field)) ?? item;
    };
    // Actions can lead to others, also in circles
    const change = (value: PdfValue): PdfValue => {
      const action = deref(value);

      if (Array.isArray(action)) {
        return action.map(change);
      }

      if (!(action instanceof PdfDict)) {
        return value;
      }

      const known = copies.get(action);

      if (known !== undefined) {
        return known;
      }

      const copy = action.clone();
      const result = value instanceof PdfRef ? this.copier.to.add(copy) : copy;
      const next = action.raw("Next");
      const hidden = action.name("S") === "Hide" ? action.raw("T") : undefined;

      copies.set(action, result);
      copy.set("Fields", action.array("Fields")?.flatMap(rename).map(fieldOf));

      if (hidden !== undefined) {
        const list = deref(hidden);
        const renamed = (Array.isArray(list) ? list : [hidden]).flatMap(rename);

        copy.set("T", Array.isArray(list) || renamed.length > 1 ? renamed : renamed[0]);
      }

      if (next !== undefined) {
        copy.set("Next", change(next));
      }

      return result;
    };

    for (const dict of new Set([
      ...[...this.annotations.values(), ...pages].map(copy => copy.dict),
      ...this.fields.values(),
    ])) {
      const actions = [...actionsIn(dict)];

      if (!actions.some(action => action.has("Fields") || action.name("S") === "Hide")) {
        continue;
      }

      const action = dict.raw("A");
      const events = dict.dict("AA")?.entries();

      if (action !== undefined) {
        dict.set("A", change(action));
      }

      if (events) {
        dict.set(
          "AA",
          new PdfDict(Object.fromEntries(events.map(([key, item]) => [key, change(item)]))),
        );
      }
    }
  }

  /**
   * Let the text of a field look as before. That is said for the field, for one above it, or for the whole form, which
   * can be something else in the other document.
   */
  private keepLook(chain: readonly PdfDict[], copies: readonly PdfDict[]): void {
    const { copier, source, target } = this;
    const [copy] = copies;

    for (const key of ["DA", "Q"]) {
      const value = valueIn(chain, key) ?? source.dict?.get(key);

      if (!copy.has(key) && value !== undefined) {
        copy.set(key, copier.copy(value));
      }
    }

    // It begins at the left if nothing says something else (Table 222)
    if (
      (valueIn(chain, "Q") ?? source.dict?.get("Q") ?? 0) === 0 &&
      (valueIn(copies, "Q") ?? target.objects.dict?.get("Q"))
    ) {
      copy.set("Q", 0);
    }
  }

  /**
   * Let a field look as before that says no font, no size and no color. The standard asks for them, but not all files
   * have them, and the other form can say them for all of its fields.
   */
  private keepDefault(chain: readonly PdfDict[], copies: readonly PdfDict[]): void {
    const { objects } = this.target;
    const isSaid = (valueIn(chain, "DA") ?? this.source.dict?.get("DA")) !== undefined;

    if (!isSaid && (valueIn(copies, "DA") ?? objects.dict?.get("DA"))) {
      // The usual name can stand for another font there
      const font = nameOfFont(objects, getStandardFont("Helvetica"));

      copies[0].set(
        "DA",
        writeDefaultAppearance({ ...readDefaultAppearance(undefined), font }, objects.context),
      );
    }
  }

  /** Let the name of a font lead to the same one as before. */
  private keepFont(dict: PdfDict): void {
    const text = dict.string("DA");
    const { font } = readDefaultAppearance(text);
    const old = font === undefined ? undefined : this.source.dict?.dict("DR")?.dict("Font");
    const entry = old?.raw(font ?? "");

    if (!text || font === undefined || entry === undefined) {
      return;
    }

    const copy = this.copier.copy(entry);
    const name = this.target.objects.addFont(
      font,
      copy instanceof PdfDict ? this.copier.to.add(copy) : copy,
    );

    if (name !== font) {
      const { bytes } = text;
      const source = Array.from(bytes, byte => String.fromCharCode(byte)).join("");
      const changed = source.replace(/\/[^\s/<>()[\]]*(?=\s+[-+.\d]+\s+Tf)/, () =>
        PdfName.of(name).toString(),
      );

      dict.set("DA", new PdfString(Uint8Array.from(changed, char => char.charCodeAt(0))));
    }
  }
}
