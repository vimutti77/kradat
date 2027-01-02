/** The objects behind the form fields of a document (ISO 32000-1, 12.7). */

import { readDefaultAppearance } from "../annotations/default-appearance";
import { scaleOf } from "../annotations/shapes";
import type { DocumentContext } from "../document/context";
import type { PdfPage } from "../document/page";
import { PdfError } from "../syntax/errors";
import { sameValue } from "../syntax/store";
import {
  deref,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
} from "../syntax/values";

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

/** Fields in a list by their names */
interface Named {
  /** How many of the list are known */
  count: number;
  names: Map<string, PdfDict>;
}

export const dictsIn = (values: readonly PdfValue[] | undefined): PdfDict[] =>
  (values ?? []).map(deref).filter(value => value instanceof PdfDict);

export class FormObjects {
  private places: Map<PdfDict, PdfPage> | undefined;
  /** The other pages of those that are on several ones, which only damaged files have */
  private shared = new Map<PdfDict, Set<PdfPage>>();
  /** The fields below others, and those at the top, by the part of the name that is their own */
  private readonly below = new Map<PdfDict, Named>();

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

  /** All pages that a widget is on. Damaged files can have one on several. */
  pagesOf(widget: PdfDict): PdfPage[] {
    const page = this.pageOf(widget);
    const pages = new Map<PdfDict, PdfPage>();

    // They can also have the same page twice
    for (const other of this.shared.get(widget) ?? []) {
      // Some of them can have been removed since then
      if (other.dict !== page?.dict && this.isOn(other, widget)) {
        pages.set(other.dict, other);
      }
    }

    return page ? [...pages.values(), page] : [];
  }

  /** What goes with a page: all on it that is on no other page as well. */
  onlyOn(page: PdfPage): Set<PdfDict> {
    const widgets = dictsIn(page.dict.array("Annots"));

    return new Set(
      widgets.filter(widget => {
        const pages = this.pagesOf(widget);

        return pages.length === 1 && pages[0] === page;
      }),
    );
  }

  /** Forget where the fields are, because that has changed. */
  moved(): void {
    this.places = undefined;
    this.below.clear();
  }

  /** Forget where these were, because they are on no page anymore. */
  left(widgets: Iterable<PdfDict>): void {
    for (const widget of widgets) {
      this.places?.delete(widget);
    }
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

  /** On which page every widget is, and the last one of several. Files do not always say it in the widget, or say it wrong */
  private widgetPages(): Map<PdfDict, PdfPage> {
    if (!this.places) {
      this.places = new Map();
      this.shared = new Map();

      for (const page of this.context.list.pages) {
        for (const dict of dictsIn(page.dict.array("Annots"))) {
          if (dict.name("Subtype") === "Widget") {
            const before = this.places.get(dict);

            if (before && before !== page) {
              this.shared.set(dict, (this.shared.get(dict) ?? new Set()).add(before));
            }

            this.places.set(dict, page);
          }
        }
      }
    }

    return this.places;
  }

  /** Put a font into the form, with a certain name if that is possible. Gives the name. */
  addFont(wanted: string, font: PdfValue): string {
    const form = this.require();
    const resources = form.dict("DR") ?? new PdfDict();
    const fonts = resources.dict("Font") ?? new PdfDict();
    const value = deref(font);
    // The same font can have come with another page or an older version of the file. Embedded ones are not complete yet
    const known = fonts
      .keys()
      .find(
        key =>
          fonts.raw(key) === font ||
          (value instanceof PdfDict && sameValue(fonts.get(key) ?? null, value)),
      );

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

    for (const part of parts) {
      const holder: PdfDict = parent ?? this.require();
      const key = parent ? "Kids" : "Fields";
      const known = this.namedIn(holder, holder.array(key) ?? []);
      let field = known.get(part);

      if (!field) {
        field = new PdfDict({
          T: PdfString.ofText(part),
          Parent: parent && objects.refOf(parent),
          Kids: [],
        });
        holder.set(key, [...(holder.array(key) ?? []), objects.add(field)]);
      }

      parent = field;
    }

    return parent;
  }

  /**
   * The fields in a list by their names. Only what was added since the last time is read, because a table can
   * have thousands of rows with fields. So this knows no names that callers change in the dictionaries, like
   * `getField()`.
   */
  private namedIn(holder: PdfDict, list: readonly PdfValue[]): ReadonlyMap<string, PdfDict> {
    let known = this.below.get(holder);

    if (!known || known.count > list.length) {
      known = { count: 0, names: new Map() };
      this.below.set(holder, known);
    }

    for (const dict of dictsIn(list.slice(known.count))) {
      const name = dict.text("T");

      if (name !== undefined && !known.names.has(name)) {
        known.names.set(name, dict);
      }
    }

    known.count = list.length;

    return known.names;
  }

  /** Put another object in the place of a field, in the form and in the order that it calculates in. */
  replace({ chain }: FieldNode, ref: PdfRef): void {
    const [field, above] = chain;
    const old = this.context.objects.refOf(field);
    const holder = above ?? this.require();
    const key = above ? "Kids" : "Fields";
    const isField = (item: PdfValue): boolean => item === old || item === field;
    const list = holder.array(key) ?? [];

    this.below.delete(holder);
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
      for (const page of this.pagesOf(widget)) {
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

      parent.set("Kids", kids.length > 0 ? kids : undefined);

      // In damaged files, it can be a field itself, with a value and a place
      if (kids.length > 0 || parent.name("Subtype") === "Widget") {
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

    this.below.clear();
    this.context.tags?.removed();
    this.leaveCertification(valueIn(node.chain, "V"));
  }

  /** The catalog also names the signature that certifies the document. Without its field, it certifies nothing. */
  private leaveCertification(signature: PdfValue | undefined): void {
    const { catalog } = this;
    const permissions = catalog?.dict("Perms");

    if (signature instanceof PdfDict && permissions?.dict("DocMDP") === signature) {
      permissions.delete("DocMDP");

      if (permissions.size === 0) {
        catalog?.delete("Perms");
      }
    }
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

  /** How long a point is on the page of a place. Files count the sizes of texts and lines in units of the page. */
  scaleAt(widget: PdfDict | undefined): number {
    const page = widget && this.pageOf(widget);

    return page ? scaleOf(page.matrix) : 1;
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

/** The name of the state that a check box or a radio button has when it is on, if the file says it. */
export function onStateOf(widget: PdfDict): string | undefined {
  const states = widget.dict("AP")?.dict("N")?.keys() ?? [];
  const current = widget.name("AS");

  return states.find(state => state !== "Off") ?? (current === "Off" ? undefined : current);
}

/**
 * Let a field say only what is still true with fewer places. Check boxes and radio buttons have a list with a value for
 * each of them, and their own value is the state of one (12.7.4.2.3). Without this, the others would get the values of those
 * that are gone.
 *
 * @param chain The field that has fewer now, and those above it
 * @param before All places that it had
 * @param keptAs What a place is now, if it is still there
 * @param why Why the field has no value anymore, for a warning
 */
export function keepPlaces(
  { name, chain }: Pick<FieldNode, "name" | "chain">,
  before: readonly PdfDict[],
  keptAs: (widget: PdfDict) => PdfDict | undefined,
  context: DocumentContext,
  why = "because the chosen button was removed",
): void {
  const type = valueIn(chain, "FT");
  const left = before.filter(keptAs);

  if (!(type instanceof PdfName) || type.text !== "Btn" || left.length === before.length) {
    return;
  }

  const [field] = chain;
  const options = valueIn(chain, "Opt");
  const isGone = (key: string): boolean => {
    const value = valueIn(chain, key);
    const state = value instanceof PdfName && value.text !== "Off" ? value.text : undefined;
    const hasState = (widget: PdfDict): boolean => onStateOf(widget) === state;

    return state !== undefined && before.some(hasState) && !left.some(hasState);
  };

  // Before the values change, which are among them
  const states = Array.isArray(options) ? newNumbers(before, left) : undefined;

  if (Array.isArray(options)) {
    field.set(
      "Opt",
      before.flatMap((widget, i) => (keptAs(widget) ? [options[i] ?? null] : [])),
    );
  }

  // What it goes back to when somebody resets the form
  if (isGone("DV")) {
    field.set("DV", PdfName.of("Off"));
  }

  if (isGone("V")) {
    const message = `The field "${name}" no longer has a value, ${why}`;

    field.set("V", PdfName.of("Off"));
    context.warn(new PdfError("invalid-use", message), [message]);
  }

  for (const widget of states ? left : []) {
    const state = onStateOf(widget)!;

    renameState(keptAs(widget)!, state, states!.get(state)!);
  }

  for (const key of states ? ["V", "DV"] : []) {
    const value = valueIn(chain, key);
    const state = value instanceof PdfName ? states!.get(value.text) : undefined;

    if (state !== undefined) {
      field.set(key, PdfName.of(state));
    }
  }
}

/**
 * The states that buttons have after some of them are gone, if a file calls them by the numbers of their values in the list.
 * Viewers look there, and would send the value of another one. Undefined for other names.
 */
function newNumbers(
  before: readonly PdfDict[],
  left: readonly PdfDict[],
): Map<string, string> | undefined {
  const states = before.map(onStateOf);
  // Several can have the same, which is the number of one of them
  const areNumbers = states.every(state => state !== undefined && states[Number(state)] === state);

  return areNumbers
    ? new Map(
        left
          .map((widget, i): [string, string] => [onStateOf(widget)!, String(i)])
          // The first of those with the same one counts
          .reverse(),
      )
    : undefined;
}

/** Call a state in another way, in a place that only this field has. */
export function renameState(widget: PdfDict, from: string, to: string): void {
  if (from === to) {
    return;
  }

  const looks = widget.dict("AP")?.clone();

  for (const key of looks?.keys() ?? []) {
    const states = looks?.dict(key)?.clone();

    if (states?.has(from)) {
      states.set(to, states.raw(from)).delete(from);
      looks?.set(key, states);
    }
  }

  widget.set("AP", looks);
  widget.set("AS", PdfName.of(widget.name("AS") === from ? to : "Off"));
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
