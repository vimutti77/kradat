import type { ObjectCopier } from "../syntax/copy";
import type { ObjectStore } from "../syntax/store";
import { deref, PdfDict, PdfName, PdfRef, PdfString } from "../syntax/values";

export interface LayerOptions {
  /** Defaults to true */
  visible?: boolean;
  /** Whether to print it. Defaults to what is visible at that time */
  print?: boolean;
  /** Keep people from showing or hiding it in the viewer */
  locked?: boolean;
}

/** Content that can be shown and hidden: an optional content group (ISO 32000-1, 8.11). */
export class PdfLayer {
  /** @internal */
  constructor(
    private readonly layers: PdfLayers,
    readonly ref: PdfRef,
    readonly dict: PdfDict,
  ) {}

  get name(): string {
    return this.dict.text("Name") ?? "";
  }

  set name(value: string) {
    this.dict.set("Name", PdfString.ofText(value));
  }

  /** Whether it is shown when the document is opened. */
  get visible(): boolean {
    const config = this.layers.config();

    return config?.name("BaseState") === "OFF"
      ? contains(config, "ON", this.ref)
      : !contains(config, "OFF", this.ref);
  }

  set visible(value: boolean) {
    const config = this.layers.config(true);

    toggle(config, "OFF", this.ref, !value);
    toggle(config, "ON", this.ref, value && config.name("BaseState") === "OFF");
  }

  get locked(): boolean {
    return contains(this.layers.config(), "Locked", this.ref);
  }

  set locked(value: boolean) {
    toggle(this.layers.config(true), "Locked", this.ref, value);
  }

  /** Whether it is printed. Undefined if that is the same as whether it is visible. */
  get print(): boolean | undefined {
    const state = this.dict.dict("Usage")?.dict("Print")?.name("PrintState");

    return state === undefined ? undefined : state === "ON";
  }

  set print(value: boolean | undefined) {
    const usage = this.dict.dict("Usage")?.clone() ?? new PdfDict();
    const config = this.layers.config(true);

    usage.set(
      "Print",
      value === undefined
        ? undefined
        : new PdfDict({ PrintState: PdfName.of(value ? "ON" : "OFF") }),
    );
    this.dict.set("Usage", usage.size > 0 ? usage : undefined);

    // Viewers look at the usage only if the configuration says so
    const events = (config.array("AS") ?? []).map(deref).filter(item => item instanceof PdfDict);
    let printing = events.find(event => event.name("Event") === "Print");

    if (!printing) {
      printing = new PdfDict({
        Event: PdfName.of("Print"),
        Category: [PdfName.of("Print")],
        OCGs: [],
      });
      config.set("AS", [...events, printing]);
    }

    toggle(printing, "OCGs", this.ref, value !== undefined);
  }
}

/** The layers of a document, in their order. */
export class PdfLayers implements Iterable<PdfLayer> {
  /** @internal */
  constructor(
    private readonly objects: ObjectStore,
    private readonly catalog: PdfDict,
  ) {}

  get size(): number {
    return [...this].length;
  }

  /** The first layer with this name. */
  get(name: string): PdfLayer | undefined {
    return [...this].find(layer => layer.name === name);
  }

  add(name: string, options: LayerOptions = {}): PdfLayer {
    const dict = new PdfDict({ Type: PdfName.of("OCG"), Name: PdfString.ofText(name) });

    return this.register(this.objects.add(dict), dict, options);
  }

  /** @internal Make a layer of an object that is in the document. */
  register(ref: PdfRef, dict: PdfDict, options: LayerOptions): PdfLayer {
    const layer = new PdfLayer(this, ref, dict);

    toggle(this.properties(), "OCGs", ref, true);
    // Viewers list only layers that have a place here
    toggle(this.config(true), "Order", ref, true);

    layer.visible = options.visible ?? true;
    layer.locked = options.locked ?? false;

    if (options.print !== undefined) {
      layer.print = options.print;
    }

    return layer;
  }

  *[Symbol.iterator](): Iterator<PdfLayer> {
    for (const ref of this.catalog.dict("OCProperties")?.array("OCGs") ?? []) {
      const dict = deref(ref);

      if (ref instanceof PdfRef && dict instanceof PdfDict) {
        yield new PdfLayer(this, ref, dict);
      }
    }
  }

  /** @internal The configuration for opening the document (8.11.4.3). */
  config(create: true): PdfDict;
  config(create?: boolean): PdfDict | undefined;
  config(create = false): PdfDict | undefined {
    const properties = create ? this.properties() : this.catalog.dict("OCProperties");

    return properties?.dict("D");
  }

  private properties(): PdfDict {
    let properties = this.catalog.dict("OCProperties");

    if (!properties) {
      properties = new PdfDict({ OCGs: [] });
      this.catalog.set("OCProperties", properties);
    }

    if (!properties.dict("D")) {
      properties.set("D", new PdfDict());
    }

    return properties;
  }
}

/** List the layers that came with the content of another document. */
export function copyLayers(source: PdfLayers, target: PdfLayers, copier: ObjectCopier): void {
  const known = new Set([...target].map(({ ref }) => ref));

  for (const layer of source) {
    const copy = copier.copyOf(layer.ref);
    const dict = deref(copy);

    if (copy instanceof PdfRef && dict instanceof PdfDict && !known.has(copy)) {
      target.register(copy, dict, layer);
    }
  }
}

const contains = (dict: PdfDict | undefined, key: string, ref: PdfRef): boolean =>
  dict?.array(key)?.includes(ref) ?? false;

/** Put a reference into an array of a dictionary, or take it out. */
function toggle(dict: PdfDict, key: string, ref: PdfRef, present: boolean): void {
  const items = dict.array(key) ?? [];

  if (items.includes(ref) !== present) {
    dict.set(key, present ? [...items, ref] : items.filter(item => item !== ref));
  }
}
