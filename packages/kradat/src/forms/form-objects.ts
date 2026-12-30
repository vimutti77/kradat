/** The objects behind the form fields of a document (ISO 32000-1, 12.7). */

import { readDefaultAppearance } from "../annotations/default-appearance";
import type { DocumentContext } from "../document/context";
import type { PdfPage } from "../document/page";
import { existingFont, type Font, getStandardFont } from "../fonts/font";
import { type StandardFontName, standardFontName } from "../fonts/standard-14";
import { deref, PdfDict, PdfRef, PdfStream, PdfString, type PdfValue } from "../syntax/values";

/** A field that has a value, and is not only a name for others below it. */
export interface FieldNode {
  /** With the names of the fields above it, separated by dots */
  name: string;
  /** The field, and those above it that it takes entries from. The nearest one comes first */
  chain: PdfDict[];
  /** Where it is on pages. This can be the field itself */
  widgets: PdfDict[];
}

/** Damaged files can have fields that contain themselves */
const MAX_DEPTH = 32;

/** Names that all programs know, also if the file does not list them */
const USUAL_NAMES: Record<string, StandardFontName> = {
  Helv: "Helvetica",
  HeBo: "Helvetica-Bold",
  HeOb: "Helvetica-Oblique",
  HeBO: "Helvetica-BoldOblique",
  TiRo: "Times-Roman",
  TiBo: "Times-Bold",
  TiIt: "Times-Italic",
  TiBI: "Times-BoldItalic",
  Cour: "Courier",
  CoBo: "Courier-Bold",
  CoOb: "Courier-Oblique",
  CoBO: "Courier-BoldOblique",
  Symb: "Symbol",
  ZaDb: "ZapfDingbats",
};

const dictsIn = (values: readonly PdfValue[] | undefined): PdfDict[] =>
  (values ?? []).map(deref).filter(value => value instanceof PdfDict);

export class FormObjects {
  private readonly fonts = new WeakMap<PdfDict, { font: Font | undefined }>();
  private places: Map<PdfDict, PdfPage> | undefined;
  /** The fields that others are below, by their names */
  private readonly parents = new Map<string, PdfDict>();

  constructor(readonly context: DocumentContext) {}

  /** The dictionary of the form, if the document has one. */
  get dict(): PdfDict | undefined {
    return this.catalog?.dict("AcroForm");
  }

  get catalog(): PdfDict | undefined {
    return this.context.objects.trailer.dict("Root");
  }

  /** Whether the viewer has to draw all fields, whatever the file says about how they look (12.7.2) */
  get isLeftToViewer(): boolean {
    return this.dict?.bool("NeedAppearances") ?? false;
  }

  set isLeftToViewer(value: boolean) {
    this.dict?.set("NeedAppearances", value || undefined);
  }

  /** The dictionary of the form. It is made if there is none. */
  require(): PdfDict {
    let { dict } = this;

    if (!dict) {
      dict = new PdfDict({ Fields: [] });
      this.catalog?.set("AcroForm", this.context.objects.add(dict));
    }

    return dict;
  }

  /** All fields with a value, in the order of the file. */
  nodes(): FieldNode[] {
    // By their fields
    const nodes = new Map<PdfDict, FieldNode>();
    const seen = new Set<PdfDict>();
    const onPages = this.widgetPages();

    const visit = (dict: PdfDict, above: PdfDict[], prefix: string): void => {
      if (seen.has(dict) || above.length > MAX_DEPTH) {
        return;
      }

      seen.add(dict);

      const name = joinNames([prefix, dict.text("T")]);
      const chain = [dict, ...above];
      const kids = dictsIn(dict.array("Kids")).filter(kid => !seen.has(kid));
      const fields = kids.filter(kid => kid.has("T"));
      const widgets = kids.filter(kid => !kid.has("T"));

      for (const widget of widgets) {
        seen.add(widget);
      }

      // Some have fields below them, and are on a page as well
      const isWidget =
        kids.length === 0
          ? dict.name("Subtype") === "Widget" || dict.has("Rect")
          : widgets.length === 0 && onPages.has(dict);

      if (fields.length === 0 || widgets.length > 0 || isWidget) {
        nodes.set(dict, { name, chain, widgets: isWidget ? [dict] : widgets });
      }

      for (const field of fields) {
        visit(field, chain, name);
      }
    };

    for (const field of dictsIn(this.dict?.array("Fields"))) {
      visit(field, [], "");
    }

    // Some programs forget to list the fields that they put on a page
    for (const widget of onPages.keys()) {
      if (seen.has(widget)) {
        continue;
      }

      const above = chainOf(widget).slice(1);
      const top = above.at(-1) ?? widget;

      if (top.has("T")) {
        visit(top, [], "");
      }

      // It knows the field above it, but that one does not know it
      if (!seen.has(widget) && above.length > 0) {
        const name = nameOf(above);
        const field = nodes.get(above[0]);

        if (widget.has("T")) {
          visit(widget, above, name);
        } else if (field) {
          field.widgets.push(widget);
        } else if (name) {
          nodes.set(above[0], { name, chain: above, widgets: [widget] });
        }
      }
    }

    return [...nodes.values()].filter(
      ({ chain, widgets }) => valueIn(chain, "FT") || widgets.length > 0,
    );
  }

  pageOf(widget: PdfDict): PdfPage | undefined {
    const known = this.places?.get(widget);

    // Pages can be removed, and annotations as well
    if (known && this.isOn(known, widget)) {
      return known;
    }

    this.places = undefined;

    return this.widgetPages().get(widget);
  }

  /** Forget where the fields are, because that has changed. */
  moved(): void {
    this.places = undefined;
    this.parents.clear();
  }

  /** Remember where a new one is. */
  placed(widget: PdfDict, page: PdfPage): void {
    this.places?.set(widget, page);
  }

  private isOn(page: PdfPage, widget: PdfDict): boolean {
    return (
      this.context.list.pages.includes(page) &&
      (page.dict.array("Annots") ?? []).some(item => deref(item) === widget)
    );
  }

  /** On which page every widget is. Files do not always say it in the widget, or say it wrong */
  private widgetPages(): Map<PdfDict, PdfPage> {
    if (!this.places) {
      this.places = new Map();

      for (const page of this.context.list.pages) {
        for (const dict of dictsIn(page.dict.array("Annots"))) {
          if (dict.name("Subtype") === "Widget") {
            this.places.set(dict, page);
          }
        }
      }
    }

    return this.places;
  }

  /** The font that a name in `/DA` stands for. */
  fontNamed(name: string | undefined, widget: PdfDict): Font | undefined {
    if (name === undefined) {
      return undefined;
    }

    const look = widget.dict("AP")?.get("N");

    // The form should list it. If it does not, what the field looks like now can know it
    for (const holder of [
      this.dict?.dict("DR"),
      look instanceof PdfStream ? look.dict : undefined,
    ]) {
      const fonts = (holder?.dict("Font") ? holder : holder?.dict("Resources"))?.dict("Font");
      const ref = fonts?.ref(name);
      const dict = fonts?.dict(name);

      if (dict) {
        const font = this.fontOf(dict, ref);

        if (font) {
          return font;
        }
      }
    }

    const usual = Object.hasOwn(USUAL_NAMES, name) ? USUAL_NAMES[name] : standardFontName(name);

    return usual && getStandardFont(usual);
  }

  /** The name of a font for `/DA`. The form gets the font if it does not have it. */
  nameOfFont(font: Font): string {
    const { ref } = this.context.fonts.get(font);
    const usual = Object.keys(USUAL_NAMES).find(key => USUAL_NAMES[key] === font.name);

    this.context.changed(this.context.fonts);

    if (ref.value instanceof PdfDict) {
      // It cannot be read before it is complete
      this.fonts.set(ref.value, { font });
    }

    return this.addFont(usual ?? (font.name.replace(/[^\w-]/g, "") || "F"), ref);
  }

  /** Put a font into the form, with a certain name if that is possible. Gives the name. */
  addFont(wanted: string, font: PdfValue): string {
    const form = this.require();
    const resources = form.dict("DR") ?? new PdfDict();
    const fonts = resources.dict("Font") ?? new PdfDict();
    const known = fonts.keys().find(key => fonts.raw(key) === font);

    if (known !== undefined) {
      return known;
    }

    let name = wanted;

    for (let i = 2; fonts.has(name); i++) {
      name = `${wanted}${i}`;
    }

    form.set("DR", resources.set("Font", fonts.set(name, font)));

    return name;
  }

  private fontOf(dict: PdfDict, ref: PdfRef | undefined): Font | undefined {
    let known = this.fonts.get(dict);

    if (!known) {
      const { objects } = this.context;

      known = { font: existingFont(ref ?? objects.refOf(dict) ?? objects.add(dict)) };
      this.fonts.set(dict, known);
    }

    return known.font;
  }

  /** The field that others are below, if there is one with this name. */
  parentNamed(name: string): PdfDict | undefined {
    let parent: PdfDict | undefined;

    for (const part of name.split(".")) {
      const kids = parent ? parent.array("Kids") : this.dict?.array("Fields");

      parent = dictsIn(kids).find(dict => dict.text("T") === part);

      if (!parent) {
        return undefined;
      }
    }

    return parent;
  }

  /** The field that others are below, by the parts of its name. It is made if there is none. */
  parentFor(parts: readonly string[]): PdfDict | undefined {
    const { objects } = this.context;
    let parent: PdfDict | undefined;

    for (const [i, part] of parts.entries()) {
      const holder: PdfDict = parent ?? this.require();
      const key = parent ? "Kids" : "Fields";
      const name = parts.slice(0, i + 1).join(".");
      let field =
        this.parents.get(name) ?? dictsIn(holder.array(key)).find(dict => dict.text("T") === part);

      if (!field) {
        field = new PdfDict({
          T: PdfString.ofText(part),
          Parent: parent && objects.refOf(parent),
          Kids: [],
        });
        holder.set(key, [...(holder.array(key) ?? []), objects.add(field)]);
      }

      this.parents.set(name, field);
      parent = field;
    }

    return parent;
  }

  /** Put another object in the place of a field, in the form and in the order that it calculates in. */
  replace({ chain }: FieldNode, ref: PdfRef): void {
    const [field, above] = chain;
    const old = this.context.objects.refOf(field);
    const holder = above ?? this.require();
    const key = above ? "Kids" : "Fields";
    const isField = (item: PdfValue): boolean => item === old || item === field;
    const list = holder.array(key) ?? [];

    // Some programs forget to list a field
    holder.set(
      key,
      list.some(isField) ? list.map(item => (isField(item) ? ref : item)) : [...list, ref],
    );

    const order = this.dict?.array("CO");

    if (order?.some(isField)) {
      this.dict?.set(
        "CO",
        order.map(item => (isField(item) ? ref : item)),
      );
    }
  }

  /** Take a field out of the form, with those above it that have nothing else below them. */
  remove(node: FieldNode): void {
    const { objects } = this.context;
    // References as well, because it takes long to look up every item of a large form
    const gone = new Set<PdfValue>();
    const add = (dict: PdfDict) => gone.add(dict).add(objects.refOf(dict) ?? dict);
    const without = (items: readonly PdfValue[] | undefined): PdfValue[] =>
      (items ?? []).filter(item => !gone.has(item));

    [node.chain[0], ...node.widgets].forEach(add);

    for (const widget of node.widgets) {
      const page = this.pageOf(widget);

      if (page) {
        const left = without(page.dict.array("Annots"));

        page.dict.set("Annots", left.length > 0 ? left : undefined);
      }
    }

    for (const parent of node.chain.slice(1)) {
      const before = parent.array("Kids") ?? [];
      const kids = without(before);

      if (kids.length === before.length) {
        // It does not know of this field, and can be one itself
        break;
      }

      parent.set("Kids", kids);

      if (kids.length > 0) {
        break;
      }

      add(parent);
    }

    const form = this.dict;

    form?.set("Fields", without(form.array("Fields")));

    if (form?.has("CO")) {
      form.set("CO", without(form.array("CO")));
    }

    for (const item of gone) {
      if (item instanceof PdfRef) {
        objects.remove(item);
      } else if (item instanceof PdfDict) {
        this.places?.delete(item);
      }
    }

    this.parents.clear();
    this.context.tags?.removed();
  }

  /**
   * Take away what lets viewers show something else than the fields: the form in the old format
   * XFA, which some of them prefer.
   */
  dropXfa(): void {
    this.dict?.delete("XFA");
    // Viewers would only show it to users of the old format
    this.catalog?.delete("NeedsRendering");
  }

  /** What `/DA` says for a field. */
  textStyleOf(chain: readonly PdfDict[]) {
    const source = [...chain, ...(this.dict ? [this.dict] : [])].find(dict => dict.string("DA"));

    return readDefaultAppearance(source?.string("DA"));
  }
}

/** The entry of a field, which can be in a field above it (12.7.3.1) */
export function valueIn(chain: readonly PdfDict[], key: string) {
  for (const dict of chain) {
    const value = dict.get(key);

    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
}

/** A field, and all those above it. */
export function chainOf(field: PdfDict): PdfDict[] {
  const chain = [field];

  // Damaged files have fields that are above themselves
  for (let above = field.dict("Parent"); above && !chain.includes(above);) {
    chain.push(above);
    above = above.dict("Parent");
  }

  return chain;
}

/** The full name of a field, from itself and those above it. */
export const nameOf = (chain: readonly PdfDict[]): string =>
  joinNames(chain.map(dict => dict.text("T")).reverse());

/** The full name of a field, from its own and those above it. The one at the top comes first */
const joinNames = (names: ReadonlyArray<string | undefined>): string =>
  names.filter(name => name !== undefined && name !== "").join(".");
