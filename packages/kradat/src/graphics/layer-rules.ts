/** What layers and rules about layers show and hide (ISO 32000-1, 8.11.2). */

import { PdfError, type Reporter, reportValue } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import {
  deref,
  isName,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  type PdfValue,
  toDict,
} from "../syntax/values";

/** Whether a layer is shown. Undefined if people can still change that */
export type LayerState = (layer: PdfRef) => boolean | undefined;

/** A layer, or a rule about layers such as `[/And layer [/Not layer]]` (table 99) */
export type LayerRule = PdfRef | PdfArray;

/** The document that layers belong to */
export interface LayerContext extends Reporter {
  readonly objects: ObjectStore;
}

/** How deep a rule about layers can go. PDF files can have arrays that contain themselves */
const MAX_DEPTH = 10;
/** How many layers and rules to look at for one rule, where some of them use each other many times */
const MAX_STEPS = 10_000;

/**
 * Whether a layer is still in the document. Without it, everyone would see what is drawn on it.
 *
 * @param outcome How it goes on without the layer, if that is no reason to stop
 */
export function hasLayer(
  { ref }: { readonly ref: PdfRef },
  context: LayerContext,
  outcome: string,
): boolean {
  if (!isLayer(ref)) {
    reportValue(
      context,
      "This is not a layer. Pass what addLayer() or getLayer() returns",
      outcome,
    );

    return false;
  }

  if (ref.document !== context.objects) {
    throw new PdfError("foreign-object", "The layer belongs to another document");
  }

  if (ref.value === null) {
    const message = "The layer was removed from the document";

    // A drawing that is left out is something else than a layer that stays as it is
    context.report(new PdfError("invalid-use", message), [message + outcome], outcome);
  }

  return ref.value !== null;
}

/** Whether something is a layer, or was one. Pages and stamps have a `ref` as well, and viewers ignore them here. */
function isLayer(ref: unknown): ref is PdfRef {
  if (!(ref instanceof PdfRef)) {
    return false;
  }

  const { value } = ref;

  // Rules about layers count as well. Damaged files do not say what it is
  return (
    value === null ||
    (value instanceof PdfDict && ["OCG", "OCMD", undefined].includes(value.name("Type")))
  );
}

export class LayerRules {
  /** Pages can use the same rule thousands of times */
  private readonly known = new Map<PdfDict, boolean | LayerRule>();

  constructor(private readonly state: LayerState) {}

  /** Whether content with this layer or rule is hidden. */
  hide(value: PdfValue | undefined): boolean {
    return this.decide(value) === false;
  }

  /** Whether content with this layer or rule is shown. If that can change, this is what it depends on. */
  decide(value: PdfValue | undefined): boolean | LayerRule {
    const dict = toDict(value);

    if (!dict) {
      return true;
    }

    if (!isName(dict.raw("Type"), "OCMD")) {
      return value instanceof PdfRef ? (this.state(value) ?? value) : true;
    }

    const rule = this.known.get(dict) ?? simplify(ruleOf(dict), this.state);

    this.known.set(dict, rule);

    return rule;
  }
}

/** The rule of a dictionary (8.11.2.2). Without one, everything is shown. */
function ruleOf(dict: PdfDict): readonly PdfValue[] {
  // It comes before the older kind of rule (table 99)
  const rule = dict.array("VE");

  if (rule) {
    return rule;
  }

  const target = dict.get("OCGs");
  const layers = (Array.isArray(target) ? target : [dict.raw("OCGs") ?? null]).filter(
    layer => layer instanceof PdfRef && toDict(layer) !== undefined,
  );
  const [and, or, not] = ["And", "Or", "Not"].map(name => PdfName.of(name));

  if (layers.length === 0) {
    return [and];
  }

  switch (dict.name("P")) {
    case "AllOn":
      return [and, ...layers];
    case "AnyOff":
      return [not, [and, ...layers]];
    case "AllOff":
      return [not, [or, ...layers]];
    default:
      return [or, ...layers];
  }
}

/** What is left of a rule such as "A and not B" if some of the layers cannot change (table 99). */
function simplify(
  [first, ...items]: readonly PdfValue[],
  state: LayerState,
  depth = 0,
  steps = { left: MAX_STEPS },
): boolean | LayerRule {
  const operator = deref(first);
  const name = operator instanceof PdfName ? operator.text : "";

  if (depth >= MAX_DEPTH || steps.left <= 0 || !["And", "Or", "Not"].includes(name)) {
    return true;
  }

  steps.left -= items.length;

  const decide = (item: PdfValue): boolean | LayerRule => {
    const rule = deref(item);

    return Array.isArray(rule)
      ? simplify(rule, state, depth + 1, steps)
      : !(item instanceof PdfRef) || (state(item) ?? item);
  };

  if (name === "Not") {
    const rule = items.length > 0 && decide(items[0]);

    return typeof rule === "boolean" ? !rule : [PdfName.of(name), rule];
  }

  // A single one can decide it for all: one that is shown for "or", and one that is hidden for "and"
  const deciding = name === "Or";
  const open: LayerRule[] = [];

  for (const item of items) {
    const rule = decide(item);

    if (rule === deciding) {
      return deciding;
    }

    if (typeof rule !== "boolean") {
      open.push(rule);
    }
  }

  return open.length > 1 ? [PdfName.of(name), ...open] : (open[0] ?? !deciding);
}
