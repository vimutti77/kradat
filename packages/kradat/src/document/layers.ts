import { hasLayer, type LayerContext } from "../graphics/layer-rules";
import type { ObjectCopier } from "../syntax/copy";
import { type ChangeKind, changesOf, optionsOf, textFrom } from "../syntax/options";
import { deref, PdfDict, PdfName, PdfRef, PdfString } from "../syntax/values";
import type { PdfDocument } from "./document";

export interface AddLayerOptions {
  /** Whether viewers show the layer when they open the document. Defaults to true */
  visible?: boolean;
  /** Whether to print the layer. Defaults to its visibility at that time */
  print?: boolean;
  /** Whether to prevent people from showing or hiding the layer in the viewer. Defaults to false */
  locked?: boolean;
}

type LayerEvent = "View" | "Print";

/** A layer, which people can show and hide: an optional content group (ISO 32000-1, 8.11). */
export class PdfLayer {
  /** @internal */
  constructor(
    /** @internal */
    readonly context: LayerContext,
    /** The reference to the raw object of the layer */
    readonly ref: PdfRef,
    /** The raw object of the layer, for everything that the functions do not cover */
    readonly dict: PdfDict,
  ) {}

  /** The name that viewers show */
  get name(): string {
    return this.dict.text("Name") ?? "";
  }

  /** Whether viewers show the layer when they open the document */
  get visible(): boolean {
    const config = configOf(this.context);
    const state = usageOf(this.dict, "View");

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

  /** Whether people cannot show or hide the layer in the viewer */
  get locked(): boolean {
    return contains(configOf(this.context), "Locked", this.ref);
  }

  /** Whether the layer is printed. Undefined if this depends on its visibility. */
  get print(): boolean | undefined {
    const state = usageOf(this.dict, "Print");

    return state === undefined ? undefined : state === "ON";
  }
}

/** The layers of a document, in their order */
export const getLayers = (pdf: PdfDocument): PdfLayer[] => layersOf(pdf.context);

/**
 * The first layer with this name, or undefined.
 *
 * @param name The name that viewers show
 */
export const getLayer = (pdf: PdfDocument, name: string): PdfLayer | undefined =>
  getLayers(pdf).find(layer => layer.name === name);

/**
 * Add a layer to a document. To draw on it, use the option `layer` of `drawGroup()`.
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

/** The changes to a layer. Properties that you leave out stay as they are. */
export interface LayerChanges {
  /** The name that viewers show */
  name?: string | undefined;
  /** Whether viewers show the layer when they open the document */
  visible?: boolean | undefined;
  /** Whether to print the layer. With `null`, this depends on its visibility */
  print?: boolean | null | undefined;
  /** Whether to prevent people from showing or hiding the layer in the viewer */
  locked?: boolean | undefined;
}

const KINDS: { readonly [name in keyof LayerChanges]-?: ChangeKind } = {
  ...{ name: "text", visible: "no text", print: "no text or nothing", locked: "no text" },
};

/**
 * Change a layer. Properties that you leave out stay as they are.
 *
 * @param layer A layer from `getLayers()` or `addLayer()`
 * @example
 * k.updateLayer(layer, { visible: false, print: true });
 */
export function updateLayer(layer: PdfLayer, changes: LayerChanges): void {
  const { context } = layer;
  const given = changesOf(changes, KINDS, "a layer", context);

  // Without one, the layer is gone, and there is nothing to change
  if (Object.keys(given).length > 0 && hasLayer(layer, context, ". Kradat changes nothing")) {
    change(layer, propertiesOf(context).dict("D")!, given);
  }
}

/** @param config What says how the layers are when the document is opened */
function change(
  { dict, ref }: PdfLayer,
  config: PdfDict,
  { name, visible, print, locked }: LayerChanges,
): void {
  if (name !== undefined) {
    dict.set("Name", PdfString.ofText(name));
  }

  if (visible !== undefined) {
    toggle(config, "OFF", ref, !visible);
    toggle(config, "ON", ref, visible && config.name("BaseState") === "OFF");

    if (usageOf(dict, "View") !== undefined) {
      setUsage(dict, "View", visible);
    }
  }

  if (locked !== undefined) {
    toggle(config, "Locked", ref, locked);
  }

  if (print !== undefined) {
    setUsage(dict, "Print", print);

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

    toggle(printing, "OCGs", ref, print !== null);
  }
}

/** What a layer says itself about when to show it (8.11.4.4) */
const usageOf = (dict: PdfDict, event: LayerEvent): string | undefined =>
  dict.dict("Usage")?.dict(event)?.name(`${event}State`);

function setUsage(dict: PdfDict, event: LayerEvent, value: boolean | null): void {
  // Layers can share it
  const usage = dict.dict("Usage")?.clone() ?? new PdfDict();

  usage.set(
    event,
    value === null
      ? undefined
      : new PdfDict({ [`${event}State`]: PdfName.of(value ? "ON" : "OFF") }),
  );
  dict.set("Usage", usage.size > 0 ? usage : undefined);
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

  const { visible = true, locked = false, print } = options;

  change(layer, properties.dict("D")!, { visible, locked, print });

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
