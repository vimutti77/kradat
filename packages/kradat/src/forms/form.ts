import type { DocumentContext } from "../document/context";
import type { Font } from "../fonts/font";
import { PdfError } from "../syntax/errors";
import { deref, PdfDict } from "../syntax/values";
import type { AnyField } from "./fields";
import { chainOf, type FieldNode, FormObjects, keepPlaces, nameOf, valueIn } from "./form-objects";

/** What the form knows of its fields. It is made once, and then goes along with the changes */
interface Index {
  nodes: Set<FieldNode>;
  byName: Map<string, FieldNode>;
  /** The names that others are below. Some of them can be gone */
  parents: Set<string>;
  places: Map<PdfDict, FieldNode>;
  /** Whether the fields have the order of the file, and not new ones at the end */
  isSorted: boolean;
  /** It is only made when something asks, and again after a change */
  lookup?: Lookup;
}

/** Finds some fields without going through all of them */
export interface Lookup {
  /** All fields, in the order of the file */
  nodes: readonly FieldNode[];
  byName: FieldsByName;
  /** Where each of them is in the list */
  numbers: ReadonlyMap<FieldNode, number>;
  /** The field at each place */
  places: ReadonlyMap<PdfDict, FieldNode>;
}

/** A field, and one of the places where it is */
export type PlaceOfField = readonly [node: FieldNode, widget: PdfDict];

export const placesOf = (nodes: readonly FieldNode[]): PlaceOfField[] =>
  nodes.flatMap(node => node.widgets.map(widget => [node, widget] as const));

/** Fields by their names, and by those of the fields above them, which stand for all below them */
export type FieldsByName = ReadonlyMap<string, readonly FieldNode[]>;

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
  /**
   * The places with letters that no font here has, if the file leaves the form to the viewer only because of them. With
   * each of them, whether the file said that it does not look as it should.
   */
  private readonly undrawn = new Map<PdfDict, boolean>();
  /** The fonts of the form when these places were tried */
  private triedFonts: readonly Font[] | undefined;
  /** The fields as callers have them, so that a field is always the same object */
  readonly fields = new WeakMap<FieldNode, AnyField>();
  /** Whether fields are drawn for the viewer, which changes them */
  isRedrawing = false;
  private known: Index | undefined;
  private readonly nodeOf = new WeakMap<PdfDict, FieldNode>();

  constructor(context: DocumentContext) {
    this.objects = new FormObjects(context);
  }

  /** All fields in the order of the file. */
  get nodes(): readonly FieldNode[] {
    return [...this.lookup.nodes];
  }

  /**
   * What finds the fields at some places. It is kept, because a document can have thousands of fields, and be
   * divided into its pages one by one.
   */
  lookupFor(places: readonly PdfDict[]): Lookup {
    const { index } = this;

    // Callers have the dictionaries as well, and can have changed them
    if (!places.every(place => isAsBefore(place, index.places.get(place)))) {
      this.changedAll();
    }

    return this.lookup;
  }

  private get lookup(): Lookup {
    if (this.known?.isSorted === false) {
      this.known = undefined;
    }

    const { index } = this;

    return (index.lookup ??= lookupOf([...index.nodes], index.places));
  }

  get index(): Index {
    if (!this.known) {
      this.known = {
        nodes: new Set(),
        byName: new Map(),
        parents: new Set(),
        places: new Map(),
        isSorted: true,
      };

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
    index.lookup = undefined;

    return this.remember(node, index);
  }

  /** Called when a field gets an object of its own, apart from its place. */
  separated(node: FieldNode, field: PdfDict): void {
    const [before, ...above] = node.chain;

    node.chain = [field, ...above];
    this.nodeOf.set(field, node);
    // It is only a place now. If somebody gives it a name, it is another field
    this.nodeOf.delete(before);
    this.forgetLookup();

    if (field.array("Kids")?.some(kid => deref(kid) !== before)) {
      this.changedAll();
    }
  }

  /** Take one more place of a field into the index. */
  placed(node: FieldNode, widget: PdfDict): void {
    node.widgets = [...node.widgets, widget];
    this.known?.places.set(widget, node);
    this.forgetLookup();
  }

  private forgetLookup(): void {
    if (this.known) {
      this.known.lookup = undefined;
    }
  }

  /**
   * What `changeForm()` does, which everything calls before it changes something.
   *
   * @param redraw Draws fields at some of their places. The form does not know how
   */
  change(redraw: (places: readonly PlaceOfField[]) => void): void {
    this.objects.dropXfa();

    if (this.isRedrawing || !this.objects.isLeftToViewer) {
      return;
    }

    // Viewers would draw all fields again, with fonts of their own
    if (this.isLeftToViewer) {
      this.isOutdated = true;
      this.objects.isLeftToViewer = false;
      this.triedFonts = this.fonts;
      redraw(placesOf(this.nodes));
    } else if (this.triedFonts !== this.fonts) {
      const { places } = this.index;

      this.triedFonts = this.fonts;
      redraw(
        [...this.undrawn.keys()].flatMap(widget => {
          const node = places.get(widget);

          return node ? [[node, widget] as const] : [];
        }),
      );
    }
  }

  /** Whether the file leaves all fields to the viewer, and not only some that cannot be drawn here. */
  get isLeftToViewer(): boolean {
    return this.objects.isLeftToViewer && this.undrawn.size === 0;
  }

  /** Leave a place to the viewer, which may know the letters that the fonts here do not have. */
  leaveToViewer(widget: PdfDict): void {
    if (!this.isLeftToViewer) {
      this.undrawn.set(widget, this.isOutdatedAt(widget));
      this.objects.isLeftToViewer = true;
      this.triedFonts ??= this.fonts;
    }
  }

  /** Called when a place is drawn, or gone. The last one takes the form back from the viewer. */
  takeFromViewer(widget: PdfDict): void {
    if (this.undrawn.delete(widget) && this.undrawn.size === 0) {
      this.objects.isLeftToViewer = false;
    }
  }

  /** Whether what the file draws at a place is not what the field has. */
  isUndrawn(widget: PdfDict): boolean {
    return !widget.dict("AP") || this.undrawn.has(widget);
  }

  /** Whether the file says that a place does not look as it should. */
  isOutdatedAt(widget: PdfDict): boolean {
    return this.isOutdated || this.undrawn.get(widget) === true;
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

    widgets.forEach(widget => this.takeFromViewer(widget));

    if (!known?.nodes.has(node)) {
      return;
    }

    if (known.nodes.size === known.byName.size && kids.length <= widgets.length) {
      known.nodes.delete(node);
      known.byName.delete(name);
      known.lookup = undefined;
      widgets.forEach(widget => known.places.delete(widget));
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
      const message = `The signature in the field "${name}" was removed together with the field`;

      this.objects.context.warn(new PdfError("invalid-use", message), [message]);
    }
  }

  /** Take places of fields out of the form. A field goes with the last one. */
  leave(gone: ReadonlySet<PdfDict>): void {
    const { places } = this.index;

    // Only these, because apps remove hundreds of pages one by one
    for (const node of new Set([...gone].flatMap(widget => places.get(widget) ?? []))) {
      const left = node.widgets.filter(widget => !gone.has(widget));

      if (left.length === 0) {
        this.tellSigned(node);
        this.objects.remove(node);
        this.removed(node);
      } else {
        const { context } = this.objects;

        keepPlaces(node, node.widgets, widget => (gone.has(widget) ? undefined : widget), context);
        const kids = node.chain[0].array("Kids") ?? [];

        node.chain[0].set(
          "Kids",
          kids.filter(item => {
            const kid = deref(item);

            return !(kid instanceof PdfDict && node.widgets.includes(kid) && !left.includes(kid));
          }),
        );
        node.widgets = left;
        gone.forEach(widget => {
          this.known?.places.delete(widget);
          this.takeFromViewer(widget);
        });
        this.forgetLookup();
      }
    }

    // Otherwise, the next one who reads the fields would find these again
    this.objects.left(gone);
  }

  private remember(found: FieldNode, { nodes, byName, parents, places }: Index): FieldNode {
    const [dict] = found.chain;
    // It can have other places than before
    const node = Object.assign(this.nodeOf.get(dict) ?? found, found);
    const { name } = node;

    this.nodeOf.set(dict, node);
    nodes.add(node);
    node.widgets.forEach(widget => places.set(widget, node));

    if (!byName.has(name)) {
      byName.set(name, node);
    }

    for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
      parents.add(name.slice(0, dot));
    }

    return node;
  }
}

/** The fields at some places, in the order of the file. */
export function nodesAt({ numbers, places }: Lookup, wanted: readonly PdfDict[]): FieldNode[] {
  const found = new Set(wanted.flatMap(place => places.get(place) ?? []));

  return [...found].sort((a, b) => numbers.get(a)! - numbers.get(b)!);
}

/** What finds some of these fields. */
export function lookupOf(
  nodes: readonly FieldNode[],
  places: ReadonlyMap<PdfDict, FieldNode> = new Map(
    nodes.flatMap(node => node.widgets.map(widget => [widget, node] as const)),
  ),
): Lookup {
  const byName = new Map<string, FieldNode[]>();

  for (const node of nodes) {
    for (let { name } = node; name; name = name.slice(0, Math.max(name.lastIndexOf("."), 0))) {
      const known = byName.get(name);

      if (known) {
        known.push(node);
      } else {
        byName.set(name, [node]);
      }
    }
  }

  return { nodes, byName, numbers: new Map(nodes.map((node, i) => [node, i])), places };
}

/** Whether the dictionaries still say the same about a place as when all fields were read. */
function isAsBefore(widget: PdfDict, node: FieldNode | undefined): boolean {
  if (!node) {
    // Links and comments are at no place of a field, and nothing without a name is one
    return widget.name("Subtype") !== "Widget" || nameOf(chainOf(widget)) === "";
  }

  const { chain, name } = node;
  const before = widget === chain[0] ? chain : [widget, ...chain];
  const now = chainOf(widget);

  // With a name of its own, a place would be another field
  return (
    now.length === before.length &&
    now.every((dict, i) => dict === before[i]) &&
    nameOf(now) === name
  );
}

/** The form of a document. It is only read when something needs it. */
export const formOf = (context: DocumentContext): Form => (context.form ??= new Form(context));
