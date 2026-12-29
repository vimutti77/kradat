import type { DrawingContext } from "../graphics/context";
import { hasLayer, type LayerContext } from "../graphics/layer-rules";
import type { ObjectCopier } from "../syntax/copy";
import { deref, PdfDict, PdfName, PdfRef, PdfString } from "../syntax/values";

export interface LayerOptions {
  /** Whether it is shown when the document is opened. Defaults to true */
  visible?: boolean;
  /** Whether to print it. Defaults to what is visible at that time */
  print?: boolean;
  /** Keep people from showing or hiding it in the viewer. Defaults to false */
  locked?: boolean;
}

type LayerEvent = "View" | "Print";

/** Content that can be shown and hidden: an optional content group (ISO 32000-1, 8.11). */
export class PdfLayer {
  /** @internal */
  constructor(
    private readonly layers: PdfLayers,
    /** The reference to its object */
    readonly ref: PdfRef,
    /** The object of the layer, for what this class does not cover */
    readonly dict: PdfDict,
  ) {}

  /** The name that viewers show. */
  get name(): string {
    return this.dict.text("Name") ?? "";
  }

  set name(value: string) {
    this.dict.set("Name", PdfString.ofText(value));
  }

  /** Whether it is shown when the document is opened. */
  get visible(): boolean {
    const config = this.layers.config();
    const state = this.usage("View");

    // Browsers hide what is only for printing, also if the configuration does not ask for that
    if (state === "OFF") {
      return false;
    }

    // It decides itself (8.11.4.4)
    if (state && eventsOf(config, "View").some(event => contains(event, "OCGs", this.ref))) {
      return true;
    }

    return config?.name("BaseState") === "OFF"
      ? contains(config, "ON", this.ref)
      : !contains(config, "OFF", this.ref);
  }

  set visible(value: boolean) {
    const { config } = this;

    if (!config) {
      return;
    }

    toggle(config, "OFF", this.ref, !value);
    toggle(config, "ON", this.ref, value && config.name("BaseState") === "OFF");

    if (this.usage("View") !== undefined) {
      this.setUsage("View", value);
    }
  }

  /** Whether people cannot show or hide it in the viewer. */
  get locked(): boolean {
    return contains(this.layers.config(), "Locked", this.ref);
  }

  set locked(value: boolean) {
    const { config } = this;

    if (config) {
      toggle(config, "Locked", this.ref, value);
    }
  }

  /** Whether it is printed. Undefined if that is the same as whether it is visible. */
  get print(): boolean | undefined {
    const state = this.usage("Print");

    return state === undefined ? undefined : state === "ON";
  }

  set print(value: boolean | undefined) {
    const { config } = this;

    if (!config) {
      return;
    }

    this.setUsage("Print", value);

    // Viewers look at the usage only if the configuration says so
    let [printing] = eventsOf(config, "Print");

    if (!printing) {
      printing = new PdfDict({
        Event: PdfName.of("Print"),
        Category: [PdfName.of("Print")],
        OCGs: [],
      });
      config.set("AS", [...(config.array("AS") ?? []), printing]);
    }

    toggle(printing, "OCGs", this.ref, value !== undefined);
  }

  /** What says how it is shown, to change that. Undefined if the layer is gone */
  private get config(): PdfDict | undefined {
    return this.layers.configFor(this);
  }

  /** What it says itself about when to show it (8.11.4.4) */
  private usage(event: LayerEvent): string | undefined {
    return this.dict.dict("Usage")?.dict(event)?.name(`${event}State`);
  }

  private setUsage(event: LayerEvent, value: boolean | undefined): void {
    // Layers can share it
    const usage = this.dict.dict("Usage")?.clone() ?? new PdfDict();

    usage.set(
      event,
      value === undefined
        ? undefined
        : new PdfDict({ [`${event}State`]: PdfName.of(value ? "ON" : "OFF") }),
    );
    this.dict.set("Usage", usage.size > 0 ? usage : undefined);
  }
}

/** The layers of a document, in their order. */
export class PdfLayers implements Iterable<PdfLayer> {
  /** @internal */
  constructor(
    private readonly context: LayerContext,
    private readonly catalog: PdfDict,
  ) {}

  /** How many there are. */
  get size(): number {
    return [...this].length;
  }

  /**
   * The first layer with this name, or undefined.
   *
   * @param name The name that viewers show
   */
  get(name: string): PdfLayer | undefined {
    return [...this].find(layer => layer.name === name);
  }

  /** Add a layer. Draw on it with the option `layer` of `drawGroup()`. */
  add(name: string, options: LayerOptions = {}): PdfLayer {
    const dict = new PdfDict({ Type: PdfName.of("OCG"), Name: PdfString.ofText(name) });

    return this.register(this.context.objects.add(dict), dict, options);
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

  /** @internal The same, to change how one of the layers is shown. Undefined if that is gone. */
  configFor(layer: PdfLayer): PdfDict | undefined {
    return hasLayer(layer, this.context, ". Nothing is changed") ? this.config(true) : undefined;
  }

  private properties(): PdfDict {
    let properties = this.catalog.dict("OCProperties");

    if (!properties) {
      properties = new PdfDict({ OCGs: [] });
      this.catalog.set("OCProperties", properties);
    }

    if (!properties.dict("D")) {
      // It needs a name for PDF/UA and PDF/A
      properties.set("D", new PdfDict({ Name: PdfString.ofText("Default") }));
    }

    return properties;
  }
}

/** The layers of a document. Undefined if it has no catalog. */
export function layersOf(context: DrawingContext): PdfLayers | undefined {
  const catalog = context.objects.trailer.dict("Root");

  return catalog && new PdfLayers(context, catalog);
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

/** The parts of a configuration that say which layers decide themselves about an event */
const eventsOf = (config: PdfDict | undefined, name: LayerEvent): PdfDict[] =>
  (config?.array("AS") ?? [])
    .map(deref)
    .filter(item => item instanceof PdfDict)
    .filter(event => event.name("Event") === name);

/** Put a reference into an array of a dictionary, or take it out. */
function toggle(dict: PdfDict, key: string, ref: PdfRef, present: boolean): void {
  const items = dict.array(key) ?? [];

  if (items.includes(ref) !== present) {
    dict.set(key, present ? [...items, ref] : items.filter(item => item !== ref));
  }
}
