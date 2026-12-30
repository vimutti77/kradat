import type { DocumentContext } from "../document/context";
import type { PdfDocument } from "../document/document";
import { type Font, fontFrom } from "../fonts/font";
import type { FontChoice } from "../graphics/text-layout";
import { PdfError } from "../syntax/errors";
import { listFrom } from "../syntax/options";
import { deref, PdfDict } from "../syntax/values";
import type { AnyField } from "./fields";
import { type FieldNode, FormObjects, valueIn } from "./form-objects";

/** What the form knows of its fields. It is made once, and then goes along with the changes */
interface Index {
  nodes: Set<FieldNode>;
  byName: Map<string, FieldNode>;
  /** The names that others are below. Some of them can be gone */
  parents: Set<string>;
  /** Whether the fields have the order of the file, and not new ones at the end */
  isSorted: boolean;
}

/**
 * The form of a document: all of its fields, on all pages. It knows where they are, and not what
 * they can do, so that apps which only remove pages do not need the code for that.
 */
export class Form {
  readonly objects: FormObjects;
  /** Fonts for letters that the font of a field does not have */
  fonts: readonly Font[] = [];
  /** Whether the file says that its fields do not look as they should */
  isOutdated = false;
  /** The fields as callers have them, so that a field is always the same object */
  readonly fields = new WeakMap<FieldNode, AnyField>();
  /** Draws all fields again. `fields.ts` sets it, because the form does not know how */
  redraw = (): void => {
    throw new Error("The form changes without the code of its fields");
  };
  /** Whether fields are drawn for the viewer, which changes them */
  isRedrawing = false;
  private known: Index | undefined;
  private readonly nodeOf = new WeakMap<PdfDict, FieldNode>();

  constructor(context: DocumentContext) {
    this.objects = new FormObjects(context);
  }

  /** All fields in the order of the file. */
  get nodes(): readonly FieldNode[] {
    if (this.known?.isSorted === false) {
      this.known = undefined;
    }

    return [...this.index.nodes];
  }

  get index(): Index {
    if (!this.known) {
      this.known = { nodes: new Set(), byName: new Map(), parents: new Set(), isSorted: true };

      for (const node of this.objects.nodes()) {
        this.remember(node, this.known);
      }
    }

    return this.known;
  }

  /** Take a new field into the index. */
  added(node: FieldNode): FieldNode {
    const { index } = this;

    index.isSorted = false;

    return this.remember(node, index);
  }

  /** Called when a field gets an object of its own, apart from its place. */
  separated(node: FieldNode, field: PdfDict): void {
    const [before, ...above] = node.chain;

    node.chain = [field, ...above];
    this.nodeOf.set(field, node);

    if (field.array("Kids")?.some(kid => deref(kid) !== before)) {
      this.changedAll();
    }
  }

  /** Called by fields before something changes. Without a field, it is `changeForm()`. */
  change(): void {
    this.objects.dropXfa();

    // Viewers would draw all fields again, with fonts of their own
    if (!this.isRedrawing && this.objects.isLeftToViewer) {
      this.redraw();
    }
  }

  /** Forget what is known, after changes that can be anywhere in the form. */
  changedAll(): void {
    this.known = undefined;
    this.objects.moved();
  }

  /** Called after a field was removed. */
  removed(node: FieldNode): void {
    const { known } = this;
    const { name, chain, widgets } = node;
    const kids = chain[0].array("Kids") ?? [];

    if (!known?.nodes.has(node)) {
      return;
    }

    if (known.nodes.size === known.byName.size && kids.length <= widgets.length) {
      known.nodes.delete(node);
      known.byName.delete(name);
    } else {
      // In damaged files, another field can have the same name, or can be below this one
      this.changedAll();
    }
  }

  /**
   * Tell that a signature goes with its field, if there is one. Whoever takes away a page or the form did not ask for
   * that, and cannot see it: most signatures have nothing to see, and are on the first page.
   */
  tellSigned({ chain, name }: FieldNode): void {
    const value = valueIn(chain, "V");

    if (value instanceof PdfDict && value.has("Contents")) {
      const message = `The signature in the field "${name}" is gone, because the field is`;

      this.objects.context.warn(new PdfError("invalid-use", message), [message]);
    }
  }

  /** Take places of fields out of the form. A field goes with the last one. */
  leave(isGone: (widget: PdfDict) => boolean): void {
    for (const node of [...this.index.nodes]) {
      const left = node.widgets.filter(widget => !isGone(widget));

      if (left.length === node.widgets.length) {
        continue;
      }

      if (left.length === 0) {
        this.tellSigned(node);
        this.objects.remove(node);
        this.removed(node);
      } else {
        const kids = node.chain[0].array("Kids") ?? [];

        node.chain[0].set(
          "Kids",
          kids.filter(item => {
            const kid = deref(item);

            return !(kid instanceof PdfDict && node.widgets.includes(kid) && !left.includes(kid));
          }),
        );
        node.widgets = left;
      }
    }
  }

  private remember(found: FieldNode, { nodes, byName, parents }: Index): FieldNode {
    const [dict] = found.chain;
    // It can have other places than before
    const node = Object.assign(this.nodeOf.get(dict) ?? found, found);
    const { name } = node;

    this.nodeOf.set(dict, node);
    nodes.add(node);

    if (!byName.has(name)) {
      byName.set(name, node);
    }

    for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
      parents.add(name.slice(0, dot));
    }

    return node;
  }
}

/** The form of a document. It is only read when something needs it. */
export const formOf = (context: DocumentContext): Form => (context.form ??= new Form(context));

/**
 * Set fonts for letters that the font of a field does not have. Do it before you fill in a form with
 * Thai, for example, whose fields are for Latin letters only.
 *
 * @param fonts In the order to try them
 */
export function setFormFonts(pdf: PdfDocument, fonts: readonly FontChoice[]): void {
  const { context } = pdf;

  formOf(context).fonts = listFrom(fonts, "fonts of a form", context).flatMap(
    font => fontFrom(font, context, ". The others are used") ?? [],
  );
}
