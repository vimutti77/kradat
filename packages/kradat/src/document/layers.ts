import { hasLayer, type LayerContext } from "../graphics/layer-rules";
import type { ObjectCopier } from "../syntax/copy";
import { canSet, optionsOf, textFrom } from "../syntax/options";
import { deref, PdfDict, PdfName, PdfRef, PdfString } from "../syntax/values";
import type { PdfDocument } from "./document";

export interface AddLayerOptions {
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
    private readonly context: LayerContext,
    /** The reference to its object */
    readonly ref: PdfRef,
    /** The object of the layer, for what the functions do not cover */
    readonly dict: PdfDict,
  ) {}

  /** The name that viewers show. */
  get name(): string {
    return this.dict.text("Name") ?? "";
  }

  set name(value: string) {
    if (canSet(value, "text", "name of a layer", this.context) && this.config) {
      this.dict.set("Name", PdfString.ofText(value));
    }
  }

  /** Whether it is shown when the document is opened. */
  get visible(): boolean {
    const config = configOf(this.context);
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
    if (!canSet(value, "no text", "visible of a layer", this.context)) {
      return;
    }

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
    return contains(configOf(this.context), "Locked", this.ref);
  }

  set locked(value: boolean) {
    if (!canSet(value, "no text", "locked of a layer", this.context)) {
      return;
    }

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
    if (!canSet(value, "no text", "print of a layer", this.context)) {
      return;
    }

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

  /** What says how it is shown. Undefined if the layer is gone, so that there is nothing to change */
  private get config(): PdfDict | undefined {
    return hasLayer(this, this.context, ". Nothing is changed")
      ? propertiesOf(this.context).dict("D")
      : undefined;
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
export const getLayers = (pdf: PdfDocument): PdfLayer[] => layersOf(pdf.context);

/**
 * The first layer with this name, or undefined.
 *
 * @param name The name that viewers show
 */
export const getLayer = (pdf: PdfDocument, name: string): PdfLayer | undefined =>
  getLayers(pdf).find(layer => layer.name === name);

/**
 * Add a layer to a document. Draw on it with the option `layer` of `drawGroup()`.
 *
 * @param name The name that viewers show
 */
export function addLayer(pdf: PdfDocument, name: string, options: AddLayerOptions = {}): PdfLayer {
  options = optionsOf(options, pdf.context);

  const { context } = pdf;
  const dict = new PdfDict({
    Type: PdfName.of("OCG"),
    Name: PdfString.ofText(textFrom(name, "name of a layer", context)),
  });

  return register(context, context.objects.add(dict), dict, options);
}

/** The same as `getLayers()`, for what does not have the document. */
export function layersOf(context: LayerContext): PdfLayer[] {
  const refs = catalogOf(context)?.dict("OCProperties")?.array("OCGs") ?? [];

  return refs.flatMap(ref => {
    const dict = deref(ref);

    return ref instanceof PdfRef && dict instanceof PdfDict ? layerOf(context, ref, dict) : [];
  });
}

/** So that callers get the same object each time, and can look for one in the list */
const known = new WeakMap<PdfDict, PdfLayer>();

function layerOf(context: LayerContext, ref: PdfRef, dict: PdfDict): PdfLayer {
  let layer = known.get(dict);

  if (!layer) {
    layer = new PdfLayer(context, ref, dict);
    known.set(dict, layer);
  }

  return layer;
}

/** List the layers that came with the content of another document. */
export function copyLayers(source: LayerContext, target: LayerContext, copier: ObjectCopier): void {
  const listed = new Set(layersOf(target).map(({ ref }) => ref));

  for (const layer of layersOf(source)) {
    const copy = copier.copyOf(layer.ref);
    const dict = deref(copy);

    if (copy instanceof PdfRef && dict instanceof PdfDict && !listed.has(copy)) {
      register(target, copy, dict, layer);
    }
  }
}

/** Make a layer of an object that is in the document. */
function register(
  context: LayerContext,
  ref: PdfRef,
  dict: PdfDict,
  options: AddLayerOptions,
): PdfLayer {
  const layer = layerOf(context, ref, dict);
  const properties = propertiesOf(context);

  toggle(properties, "OCGs", ref, true);
  // Viewers list only layers that have a place here
  toggle(properties.dict("D")!, "Order", ref, true);

  layer.visible = options.visible ?? true;
  layer.locked = options.locked ?? false;

  if (options.print !== undefined) {
    layer.print = options.print;
  }

  return layer;
}

const catalogOf = ({ objects }: LayerContext): PdfDict | undefined => objects.trailer.dict("Root");

/** What says how the layers are when the document is opened (8.11.4.3). */
const configOf = (context: LayerContext): PdfDict | undefined =>
  catalogOf(context)?.dict("OCProperties")?.dict("D");

/** What the document says about its layers, to change it. */
function propertiesOf(context: LayerContext): PdfDict {
  const catalog = catalogOf(context);
  let properties = catalog?.dict("OCProperties");

  if (!properties) {
    properties = new PdfDict({ OCGs: [] });
    catalog?.set("OCProperties", properties);
  }

  if (!properties.dict("D")) {
    // It needs a name for PDF/UA and PDF/A
    properties.set("D", new PdfDict({ Name: PdfString.ofText("Default") }));
  }

  return properties;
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
