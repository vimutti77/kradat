/** Copies what lies on pages from one document to another, with the form fields. */

import { readDefaultAppearance } from "../annotations/default-appearance";
import { separate } from "../forms/field-place";
import { type AnyField, changeForm, drawCopied, redrawAll, toField } from "../forms/fields";
import type { Form } from "../forms/form";
import { chainOf, type FieldNode, type FormObjects, nameOf, valueIn } from "../forms/form-objects";
import { isOnlyName, joinFields, whyNotOne } from "../forms/join-fields";
import type { ObjectCopier } from "../syntax/copy";
import { PdfError } from "../syntax/errors";
import {
  deref,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";

/** A page that was copied. The same one can be copied several times */
export interface PageCopy {
  from: PdfDict;
  dict: PdfDict;
  ref: PdfRef;
}

export interface Renamed {
  from: string;
  to: string;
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
  joinFields: boolean;
}

/**
 * Copy the annotations of pages. Every page gets its own: two pages must not share one.
 *
 * Gives the fields that had to get another name, because the target has some with theirs.
 */
export function copyAnnotations(
  copies: readonly PageCopy[],
  options: CopyOptions,
  isComplete: boolean,
): Renamed[] {
  const { source } = options;

  if (options.joinFields && source === options.target) {
    const pages = new Set(copies.map(({ from }) => from));

    // Before anything is copied, because this changes what there is to copy
    for (const node of source.nodes) {
      if (node.widgets.some(widget => pages.has(source.objects.pageOf(widget)?.dict ?? widget))) {
        separate(source, node);
      }
    }
  }

  const nodes = source.objects.nodes();
  const renamed: Renamed[] = [];

  // Each copy of a page has fields of its own
  for (let left = copies; left.length > 0;) {
    const seen = new Set<PdfDict>();
    const round = left.filter(({ from }) => !seen.has(from) && seen.add(from));
    const isFirst = left === copies;

    left = left.filter(copy => !round.includes(copy));
    renamed.push(...new AnnotationCopier(options).copy(round, nodes, isComplete && isFirst));
  }

  return renamed;
}

class AnnotationCopier {
  private readonly annotations = new Map<PdfDict, AnnotationCopy>();
  private readonly fields = new Map<PdfDict, PdfDict>();
  private readonly tops: PdfDict[] = [];
  /** Fields of the target that copies are below, with the names that they have there */
  private readonly shared = new Map<PdfDict, Set<string | undefined>>();
  private readonly source: FormObjects;
  private readonly target: Form;
  private readonly copier: ObjectCopier;

  constructor(private readonly options: CopyOptions) {
    this.source = options.source.objects;
    this.target = options.target;
    this.copier = options.copier;
  }

  copy(pages: readonly PageCopy[], nodes: readonly FieldNode[], isComplete: boolean): Renamed[] {
    // First give everything its place, because annotations can refer to each other
    for (const page of pages) {
      const list = (page.from.array("Annots") ?? []).flatMap(item => {
        const from = deref(item);

        return from instanceof PdfDict ? [this.place(from, page)] : [];
      });

      page.dict.set("Annots", list.length > 0 ? list : undefined);
    }

    const used = nodes.filter(
      ({ widgets }) =>
        widgets.some(widget => this.annotations.has(widget)) ||
        // A field that is on no page, and only there to keep a value
        (isComplete && !widgets.some(widget => this.source.pageOf(widget))),
    );

    const joined = this.findSame(used);
    const others = used.filter(node => !joined.has(node));

    for (const { chain } of others) {
      this.fieldFor(chain);
    }

    for (const { from, dict, page } of this.annotations.values()) {
      this.fill(from, dict);
      dict.set("P", page.ref);
    }

    for (const { chain, widgets } of others) {
      for (const widget of widgets) {
        const copy = this.annotations.get(widget);

        if (copy && widget !== chain[0]) {
          this.putBelow(copy.dict, copy.ref, this.fields.get(chain[0]));
        }
      }
    }

    const renamed = this.fields.size > 0 ? this.finishForm(others) : [];

    for (const [node, field] of joined) {
      this.join(node, field);
    }

    return renamed;
  }

  /** The fields of the target that can be one with those of the source. */
  private findSame(nodes: readonly FieldNode[]): Map<FieldNode, AnyField> {
    const { copier, options, source, target } = this;
    const same = new Map<FieldNode, AnyField>();

    if (!options.joinFields) {
      return same;
    }

    // In damaged files, a field with a value can have others below it, which would lose their place
    const above = new Set(nodes.flatMap(({ chain }) => chain.slice(1)));

    for (const node of nodes) {
      const known = target.index.byName.get(node.name);

      if (!known) {
        continue;
      }

      const field = toField(target, known);
      const reason = above.has(node.chain[0])
        ? "one of them has others below it"
        : whyNotOne(field, toField(options.source, node));

      if (reason !== undefined) {
        const message = `The fields with the name "${node.name}" cannot be one, because ${reason}`;

        target.objects.context.warn(new PdfError("invalid-use", message), [message]);
        continue;
      }

      const old = source.context.objects.refOf(node.chain[0]);
      const ref = target.objects.context.objects.refOf(separate(target, known));

      if (old && ref && !this.annotations.has(node.chain[0])) {
        copier.assign(old, ref);
      }

      same.set(node, field);
    }

    return same;
  }

  /** Put the places of a field below another one. */
  private join(node: FieldNode, field: AnyField): void {
    const { source, target } = this;
    const places = node.widgets.flatMap(widget => this.annotations.get(widget) ?? []);

    changeForm(target);

    for (const { from, dict } of places) {
      const chain = from === node.chain[0] ? node.chain : [from, ...node.chain];

      // How the text looks is said for the field, or for the whole form
      for (const key of ["DA", "Q"]) {
        const value = valueIn(chain, key) ?? source.dict?.get(key);

        dict.set(key, value && this.copier.copy(value));
      }

      this.keepFont(dict);
    }

    joinFields(field, toField(this.options.source, node), places, !source.isLeftToViewer, value =>
      this.copier.copy(value),
    );
  }

  private place(from: PdfDict, page: PageCopy): PdfRef {
    const dict = new PdfDict();
    const ref = this.copier.to.add(dict);
    const old = this.copier.from.refOf(from);

    this.annotations.set(from, { from, dict, ref, page });

    if (old) {
      this.copier.assign(old, ref);
    }

    return ref;
  }

  /** The copy of a field, below copies of the ones above it. */
  private fieldFor([from, ...above]: readonly PdfDict[]): PdfDict {
    const known = this.fields.get(from);

    if (known) {
      return known;
    }

    const shared = this.sharedFor([from, ...above]);

    if (shared) {
      return shared;
    }

    const annotation = this.annotations.get(from);
    const dict = annotation?.dict ?? new PdfDict();
    const ref = annotation?.ref ?? this.copier.to.add(dict);
    const old = this.copier.from.refOf(from);

    this.fields.set(from, dict);

    if (old) {
      this.copier.assign(old, ref);
    }

    const parent = above.length > 0 ? this.fieldFor(above) : undefined;

    if (!annotation) {
      this.fill(from, dict);
    }

    if (parent) {
      this.putBelow(dict, ref, parent);
    } else {
      this.tops.push(dict);
    }

    return dict;
  }

  /** The field of the target that a copy can be below, if both are only names for others. */
  private sharedFor(chain: readonly PdfDict[]): PdfDict | undefined {
    const [from] = chain;
    const known =
      this.options.joinFields && chain.every(isOnlyName)
        ? this.target.objects.parentNamed(nameOf(chain))
        : undefined;

    if (!known || !chainOf(known).every(isOnlyName) || !known.has("Kids")) {
      return undefined;
    }

    this.fields.set(from, known);
    this.shared.set(known, new Set(known.array("Kids")?.map(kid => toDict(kid)?.text("T"))));

    return known;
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

  /** A name that is free, such as "city (2)". */
  private rename(field: PdfDict, names: Set<string | undefined>): void {
    const from = field.text("T") ?? "";
    let to = from;

    for (let i = 2; names.has(to); i++) {
      to = `${from} (${i})`;
    }

    names.add(to);

    if (to !== from) {
      field.set("T", PdfString.ofText(to));
    }
  }

  private finishForm(nodes: readonly FieldNode[]): Renamed[] {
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
    const names = new Set(
      (form.array("Fields") ?? []).map(item => {
        const field = deref(item);

        return field instanceof PdfDict ? field.text("T") : undefined;
      }),
    );

    for (const top of this.tops) {
      this.rename(top, names);
    }

    // They come from the source, and are below a field that was there
    const added = [...this.fields.values()].filter(dict => !this.shared.has(dict));
    const below = added.filter(dict => {
      const parent = dict.dict("Parent");
      const names = parent && this.shared.get(parent);

      if (names) {
        this.rename(dict, names);
      }

      return names !== undefined;
    });

    for (const top of [...this.tops, ...below]) {
      // What the form says for all fields can be something else in the other document
      for (const key of ["DA", "Q"]) {
        if (!top.has(key) && old?.has(key)) {
          top.set(key, copier.copy(old.raw(key) ?? null));
        }
      }
    }

    const newNames = new Map(
      [...this.fields].map(([from, dict]) => [nameOf(chainOf(from)), nameOf(chainOf(dict))]),
    );

    this.renameInActions(newNames);

    for (const dict of new Set([
      ...added,
      ...nodes.flatMap(({ widgets }) =>
        widgets.flatMap(widget => this.annotations.get(widget)?.dict ?? []),
      ),
    ])) {
      this.keepFont(dict);
    }

    form.set("Fields", [
      ...(form.array("Fields") ?? []),
      ...this.tops.map((top): PdfValue => copier.to.refOf(top) ?? top),
    ]);

    target.changedAll();

    if (isLeftToViewer && isFirst) {
      target.objects.isLeftToViewer = true;
    } else if (isLeftToViewer && !target.objects.isLeftToViewer) {
      drawCopied(target, () =>
        redrawAll(
          target,
          nodes.map(node => this.copyOf(node)),
        ),
      );
    }

    return nodes.flatMap(({ name, chain }) => {
      const to = nameOf(chainOf(this.fields.get(chain[0])!));

      return to === name ? [] : [{ from: name, to }];
    });
  }

  private copyOf({ name, chain, widgets }: FieldNode): FieldNode {
    return {
      name,
      chain: chain.map(dict => this.fields.get(dict)!),
      widgets: widgets.flatMap(widget => this.annotations.get(widget)?.dict ?? []),
    };
  }

  /** Buttons name the fields that they send or empty. Without that, they would take others. */
  private renameInActions(names: ReadonlyMap<string, string>): void {
    const seen = new Set<PdfDict>();
    // Also for a field below one that got a new name, and is not on these pages
    const newName = (name: string): string => {
      for (let end = name.length; end > 0; end = name.lastIndexOf(".", end - 1)) {
        const known = names.get(name.slice(0, end));

        if (known !== undefined) {
          return known + name.slice(end);
        }
      }

      return name;
    };

    for (const { dict } of this.annotations.values()) {
      for (let action = dict.dict("A"); action && !seen.has(action); action = action.dict("Next")) {
        seen.add(action);

        const fields = action
          .array("Fields")
          ?.map(item => (item instanceof PdfString ? PdfString.ofText(newName(item.text)) : item));

        if (fields) {
          action.set("Fields", fields);
        }
      }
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
