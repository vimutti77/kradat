/** Copies what lies on pages from one document to another, with the form fields. */

import { readDefaultAppearance } from "../annotations/default-appearance";
import { changeForm, drawCopied } from "../forms/fields";
import type { Form } from "../forms/form";
import type { FieldNode, FormObjects } from "../forms/form-objects";
import type { ObjectCopier } from "../syntax/copy";
import { deref, PdfDict, PdfName, type PdfRef, PdfString, type PdfValue } from "../syntax/values";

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

/**
 * Copy the annotations of pages. Every page gets its own: two pages must not share one.
 *
 * Gives the fields that had to get another name, because the target has some with theirs.
 */
export function copyAnnotations(
  copies: readonly PageCopy[],
  { source, target, copier }: { source: FormObjects; target: Form; copier: ObjectCopier },
  isComplete: boolean,
): Renamed[] {
  const nodes = source.nodes();
  const renamed: Renamed[] = [];

  // Each copy of a page has fields of its own
  for (let left = copies; left.length > 0;) {
    const seen = new Set<PdfDict>();
    const round = left.filter(({ from }) => !seen.has(from) && seen.add(from));
    const isFirst = left === copies;

    left = left.filter(copy => !round.includes(copy));
    renamed.push(
      ...new AnnotationCopier(source, target, copier).copy(round, nodes, isComplete && isFirst),
    );
  }

  return renamed;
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

    return this.tops.length > 0 ? this.finishForm(used) : [];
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
    const newNames = new Map<PdfDict, Renamed>();

    for (const top of this.tops) {
      const from = top.text("T") ?? "";
      let to = from;

      for (let i = 2; names.has(to); i++) {
        to = `${from} (${i})`;
      }

      names.add(to);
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

    return nodes.flatMap(({ name, chain }) => {
      const change = newNames.get(this.fields.get(chain[chain.length - 1])!);

      return change && change.from !== change.to
        ? [{ from: name, to: change.to + name.slice(change.from.length) }]
        : [];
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
  private renameInActions(renamed: readonly Renamed[]): void {
    const names = new Map(renamed.map(({ from, to }) => [from, to]));
    const seen = new Set<PdfDict>();

    for (const { dict } of this.annotations.values()) {
      for (let action = dict.dict("A"); action && !seen.has(action); action = action.dict("Next")) {
        seen.add(action);

        const fields = action.array("Fields")?.map(item => {
          const [top, ...rest] = item instanceof PdfString ? item.text.split(".") : [];
          const name = names.get(top ?? "");

          return name === undefined ? item : PdfString.ofText([name, ...rest].join("."));
        });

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
