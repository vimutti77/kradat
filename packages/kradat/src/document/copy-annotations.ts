/** Copies what lies on pages from one document to another, with the form fields. */

import { readDefaultAppearance } from "../annotations/default-appearance";
import { changeForm, drawCopied } from "../forms/fields";
import type { Form } from "../forms/form";
import type { FieldNode, FormObjects } from "../forms/form-objects";
import type { ObjectCopier } from "../syntax/copy";
import { deref, PdfDict, PdfName, PdfRef, PdfString, type PdfValue } from "../syntax/values";
import { copyCalculations } from "./copy-calculations";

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

/**
 * Copy the annotations of pages. Every page gets its own: two pages must not share one.
 *
 * Gives the fields that had to get another name, because the target has some with theirs, and the
 * names of those that viewers do not calculate anymore.
 */
export function copyAnnotations(
  copies: readonly PageCopy[],
  { source, target, copier }: { source: FormObjects; target: Form; copier: ObjectCopier },
  isComplete: boolean,
): CopiedFields {
  const nodes = source.nodes();
  const all: CopiedFields = { renamed: [], uncalculated: [] };

  // Each copy of a page has fields of its own
  for (let left = copies; left.length > 0;) {
    const seen = new Set<PdfDict>();
    const round = left.filter(({ from }) => !seen.has(from) && seen.add(from));
    const isFirst = left === copies;

    left = left.filter(copy => !round.includes(copy));

    const { renamed, uncalculated } = new AnnotationCopier(source, target, copier).copy(
      round,
      nodes,
      isComplete && isFirst,
    );

    all.renamed.push(...renamed);
    all.uncalculated.push(...uncalculated);
  }

  return all;
}

class AnnotationCopier {
  private readonly annotations = new Map<PdfDict, AnnotationCopy>();
  private readonly fields = new Map<PdfDict, PdfDict>();
  private readonly tops: PdfDict[] = [];

  constructor(
    private readonly source: FormObjects,
    private readonly target: Form,
    private readonly copier: ObjectCopier,
  ) {}

  copy(pages: readonly PageCopy[], nodes: readonly FieldNode[], isComplete: boolean): CopiedFields {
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

    for (const { chain } of used) {
      this.fieldFor(chain);
    }

    for (const { from, dict, page } of this.annotations.values()) {
      this.fill(from, dict);
      dict.set("P", page.ref);
    }

    for (const { chain, widgets } of used) {
      for (const widget of widgets) {
        const copy = this.annotations.get(widget);

        if (copy && widget !== chain[0]) {
          this.putBelow(copy.dict, copy.ref, this.fields.get(chain[0]));
        }
      }
    }

    return this.tops.length > 0 ? this.finishForm(used, nodes) : { renamed: [], uncalculated: [] };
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

  private finishForm(nodes: readonly FieldNode[], all: readonly FieldNode[]): CopiedFields {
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
    const taken = new Set(
      (form.array("Fields") ?? []).map(item => {
        const field = deref(item);

        return field instanceof PdfDict ? field.text("T") : undefined;
      }),
    );
    const newNames = new Map<PdfDict, Renamed>();

    for (const top of this.tops) {
      const from = top.text("T") ?? "";
      let to = from;

      for (let i = 2; taken.has(to); i++) {
        to = `${from} (${i})`;
      }

      taken.add(to);
      newNames.set(top, { from, to });

      if (to !== from) {
        top.set("T", PdfString.ofText(to));
      }

      // What the form says for all fields can be something else in the other document
      for (const key of ["DA", "Q"]) {
        if (!top.has(key) && old?.has(key)) {
          top.set(key, copier.copy(old.raw(key) ?? null));
        }
      }
    }

    this.renameInActions([...newNames.values()]);

    for (const dict of new Set([
      ...this.fields.values(),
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

    if (isLeftToViewer && isFirst) {
      target.objects.isLeftToViewer = true;
    } else if (isLeftToViewer && !target.objects.isLeftToViewer) {
      drawCopied(
        target,
        nodes.map(node => this.copyOf(node)),
      );
    }

    const names = new Map(
      nodes.map(node => {
        const { from, to } = newNames.get(this.fields.get(node.chain.at(-1)!)!)!;

        return [node, to + node.name.slice(from.length)];
      }),
    );
    const { fields, leftOut } = copyCalculations({
      ...{ source, nodes: all, names },
      copyOf: dict => this.fields.get(dict) ?? this.annotations.get(dict)?.dict,
    });

    if (fields.length > 0) {
      form.set("CO", [
        ...(form.array("CO") ?? []),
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
      chain: chain.map(dict => this.fields.get(dict)!),
      widgets: widgets.flatMap(widget => this.annotations.get(widget)?.dict ?? []),
    };
  }

  /**
   * Buttons name the fields that they send, empty or hide. Without that, they would take others.
   * Each copy of a page gets actions of its own, because it has other names than the next one.
   */
  private renameInActions(renamed: readonly Renamed[]): void {
    const names = new Map(renamed.map(({ from, to }) => [from, to]));
    const copies = new Map<PdfDict, PdfValue>();
    const rename = (item: PdfValue): PdfValue => {
      const [top, ...rest] = item instanceof PdfString ? item.text.split(".") : [];
      const name = names.get(top ?? "");

      return name === undefined ? item : PdfString.ofText([name, ...rest].join("."));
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
      const hidden = action.name("S") === "Hide" ? action.get("T") : undefined;

      copies.set(action, result);
      copy.set("Fields", action.array("Fields")?.map(rename));

      if (hidden !== undefined) {
        copy.set("T", Array.isArray(hidden) ? hidden.map(rename) : rename(hidden));
      }

      if (next !== undefined) {
        copy.set("Next", change(next));
      }

      return result;
    };

    for (const { dict } of this.annotations.values()) {
      const action = dict.raw("A");

      if (action !== undefined) {
        dict.set("A", change(action));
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
