/** Goes through what the content of a page draws, also in forms (ISO 32000-1, 8.10 and 8.11). */

import { decodeStream } from "../syntax/filters";
import {
  deref,
  isName,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { Matrix } from "./matrix";
import { readContent } from "./read-content";

export interface WalkOptions {
  resources: PdfDict;
  /** The size of the page. What is outside of it is left out */
  width: number;
  height: number;
  /** From the coordinates of the content to those of the page */
  matrix: Matrix;
  /** Whether a layer is hidden */
  isHidden?: (layer: PdfRef) => boolean;
}

/** Content between `BDC` and `EMC` */
export interface Mark {
  isHidden: boolean;
  properties: PdfDict | undefined;
  /** How much was found before it */
  start: number;
}

/** Forms can be in each other. Damaged files have forms that contain themselves */
const MAX_DEPTH = 24;
/** How many bytes of forms and patterns to read for a page. A few can use each other many times */
const MAX_FORM_BYTES = 1 << 26;
/** What each of them counts at least */
const MIN_FORM_BYTES = 1 << 10;

/**
 * Keeps track of where content is and whether it can be seen.
 *
 * @template State What `q` keeps, and `Q` brings back
 */
export abstract class ContentWalker<State extends { matrix: Matrix }> {
  private saved: State[] = [];
  private readonly marks: Mark[] = [];
  /** How many of them are hidden. Damaged files can have very many marks, so nothing goes through them */
  private hiddenMarks = 0;
  /** How many of the marks are from outside of the form that is being read */
  private outerMarks = 0;
  private depth = 0;
  private formBytes = 0;
  protected readonly layers: LayerRules;

  constructor(
    protected readonly options: WalkOptions,
    protected state: State,
  ) {
    this.layers = new LayerRules(options.isHidden);
  }

  read(content: Uint8Array, resources: PdfDict, matrix: Matrix): void {
    const { state, saved, outerMarks } = this;

    this.state = { ...state, matrix };
    this.saved = [];
    this.outerMarks = this.marks.length;

    readContent(content, (operator, operands, start, end) =>
      this.run(operator, operands, resources, start, end),
    );

    while (this.marks.length > this.outerMarks) {
      this.endMark();
    }

    Object.assign(this, { state, saved, outerMarks });
  }

  /** How much was found until now */
  protected abstract get count(): number;

  protected onMarkEnd(_mark: Mark): void {}

  protected onImage(_image: PdfStream, _ref: PdfRef | undefined, _resources: PdfDict): void {}

  protected get isHidden(): boolean {
    return this.hiddenMarks > 0;
  }

  /** Do what an operator does. Its place in the content is for those that change it. */
  protected run(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    _start: number,
    _end: number,
  ): void {
    switch (operator) {
      case "q":
        this.saved.push({ ...this.state });
        break;
      case "Q":
        this.state = this.saved.pop() ?? this.state;
        break;
      case "cm":
        this.state.matrix = matrixOf(operands).then(this.state.matrix);
        break;
      case "BMC":
      case "BDC":
        this.startMark(operands, resources);
        break;
      case "EMC":
        this.endMark();
        break;
      case "Do":
        this.drawObject(resources.dict("XObject")?.raw(nameOf(operands[0])), resources);
        break;
      case "BI":
        if (operands[0] instanceof PdfStream && !this.isHidden) {
          this.onImage(operands[0], undefined, resources);
        }

        break;
      default:
    }
  }

  private startMark(operands: PdfValue[], resources: PdfDict): void {
    const [tag, value] = operands;
    const properties =
      value instanceof PdfName ? resources.dict("Properties")?.raw(value.text) : value;
    const isHidden = isName(tag, "OC") && this.layers.hide(properties);

    this.marks.push({ isHidden, properties: toDict(properties), start: this.count });
    this.hiddenMarks += Number(isHidden);
  }

  private endMark(): void {
    // A form cannot end what was started outside of it
    const mark = this.marks.length > this.outerMarks ? this.marks.pop() : undefined;

    if (mark) {
      this.hiddenMarks -= Number(mark.isHidden);
      this.onMarkEnd(mark);
    }
  }

  private drawObject(value: PdfValue | undefined, resources: PdfDict): void {
    const object = deref(value);

    if (
      !(object instanceof PdfStream) ||
      this.isHidden ||
      this.layers.hide(object.dict.raw("OC"))
    ) {
      return;
    }

    switch (object.dict.name("Subtype")) {
      case "Form":
        this.readPart(object, resources, ownMatrix(object).then(this.state.matrix));
        break;
      case "Image":
        this.onImage(object, value instanceof PdfRef ? value : undefined, resources);
        break;
      default:
    }
  }

  /** Go through a form or a pattern, which have resources of their own. */
  protected readPart(stream: PdfStream, resources: PdfDict, matrix: Matrix): void {
    if (this.depth >= MAX_DEPTH || this.formBytes > MAX_FORM_BYTES) {
      return;
    }

    const { data } = decodeStream(stream);

    this.depth++;
    this.formBytes += Math.max(data.length, MIN_FORM_BYTES);
    // Old files have forms that use what the page has (7.8.3)
    this.read(data, stream.dict.dict("Resources") ?? resources, matrix);
    this.depth--;
  }
}

/** Knows which layers, and which rules about layers, hide content (8.11.2). */
export class LayerRules {
  /** Pages can use the same rule thousands of times */
  private readonly known = new Map<PdfDict, boolean>();

  constructor(private readonly isHidden: WalkOptions["isHidden"]) {}

  /** Whether content with this layer or rule is hidden. */
  hide(value: PdfValue | undefined): boolean {
    const { isHidden } = this;
    const dict = toDict(value);

    if (!isHidden || !dict) {
      return false;
    }

    if (dict.name("Type") !== "OCMD") {
      return value instanceof PdfRef && isHidden(value);
    }

    const known = this.known.get(dict) ?? isHiddenByRule(dict, isHidden);

    this.known.set(dict, known);

    return known;
  }
}

/** Whether a rule about layers hides content (8.11.2.2). */
function isHiddenByRule(dict: PdfDict, isHidden: (layer: PdfRef) => boolean): boolean {
  // It comes before the older kind of rule (table 99)
  const rule = dict.array("VE");

  if (rule) {
    return !isMet(rule, isHidden);
  }

  const target = dict.get("OCGs");
  const layers = (Array.isArray(target) ? target : [dict.raw("OCGs")])
    .filter(layer => layer instanceof PdfRef)
    .filter(layer => toDict(layer) !== undefined);

  if (layers.length === 0) {
    return false;
  }

  switch (dict.name("P")) {
    case "AllOn":
      return layers.some(isHidden);
    case "AnyOff":
      return !layers.some(isHidden);
    case "AllOff":
      return !layers.every(isHidden);
    default:
      return layers.every(isHidden);
  }
}

/** From the coordinates of a form or a pattern to those around it. */
export const ownMatrix = ({ dict }: PdfStream): Matrix =>
  Matrix.from(dict.numbers("Matrix")) ?? Matrix.identity;

/** How deep a rule about layers can go. PDF files can have arrays that contain themselves */
const MAX_RULE_DEPTH = 10;
/** How many layers and rules to look at for one rule, where some of them use each other many times */
const MAX_RULE_STEPS = 10_000;

/** Whether a rule such as "A and not B" lets people see something (8.11.2.2). */
function isMet(
  [operator, ...items]: readonly PdfValue[],
  isHidden: (layer: PdfRef) => boolean,
  depth = 0,
  steps = { left: MAX_RULE_STEPS },
): boolean {
  const isTrue = (item: PdfValue): boolean => {
    const rule = deref(item);

    return Array.isArray(rule)
      ? isMet(rule, isHidden, depth + 1, steps)
      : !(item instanceof PdfRef && isHidden(item));
  };

  if (depth >= MAX_RULE_DEPTH || steps.left <= 0) {
    return true;
  }

  steps.left -= items.length;

  switch (nameOf(deref(operator))) {
    case "And":
      return items.every(isTrue);
    case "Or":
      return items.some(isTrue);
    case "Not":
      return items.length === 0 || !isTrue(items[0]);
    default:
      return true;
  }
}

export const nameOf = (value: PdfValue | undefined): string =>
  value instanceof PdfName ? value.text : "";

/** The transformation from the operands of `cm` or `Tm`. */
export const matrixOf = (operands: PdfValue[]): Matrix =>
  Matrix.from(operands.slice(-6).map(value => (typeof value === "number" ? value : 0))) ??
  Matrix.identity;
