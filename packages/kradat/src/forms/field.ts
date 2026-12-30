import { READ_ONLY } from "../annotations/appearance";
import { canWrite, chooseFonts } from "../annotations/named-fonts";
import type { PdfPage } from "../document/page";
import { findMissingLetters, type Font, getStandardFont } from "../fonts/font";
import { standardFontName } from "../fonts/standard-14";
import type { Color } from "../graphics/color";
import { type Box, boxFromArray } from "../graphics/matrix";
import type { FontChoice } from "../graphics/text-layout";
import { textSizeOf } from "../graphics/values";
import { type Reporter, reportValue, wordOf, type Words } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { canSet } from "../syntax/options";
import { decodeText } from "../syntax/text-string";
import {
  deref,
  type PdfDict,
  PdfName,
  PdfStream,
  PdfString,
  type PdfValue,
} from "../syntax/values";
import type { Drawing, FieldAlign, FieldTextLook } from "./field-text";
import type { Form } from "./form";
import { type FieldNode, type FormObjects, valueIn } from "./form-objects";
import { type Frame, readFrame } from "./frame";
import { setContent } from "./widget-look";

/** What a field can have as its value, see the classes of the fields. */
export type FieldValue = string | boolean | readonly string[] | undefined;

/** A place where a field is on a page. The same field can be in several places. */
export interface FieldPlace {
  /** The page that it is on */
  readonly page: PdfPage;
  /** Where it is on the page */
  readonly box: Readonly<Box>;
  /** The object of the place, for what this does not cover */
  readonly dict: PdfDict;
}

/** So that callers get the same object each time, and can look for one in the list */
const known = new WeakMap<PdfDict, FieldPlace>();

/** A place where a field is, with what the file says now: pages can be turned, and fields moved. */
export function placeOf(objects: FormObjects, dict: PdfDict, page: PdfPage): FieldPlace {
  let place = known.get(dict);

  if (!place) {
    place = {
      get page() {
        // The last one that it was on, if it was removed since
        return (page = objects.pageOf(dict) ?? page);
      },
      get box() {
        return boxOn(this.page, dict) ?? { x: 0, y: 0, width: 0, height: 0 };
      },
      dict,
    };
    known.set(dict, place);
  }

  return place;
}

/** Undefined if the file does not say where it is. */
function boxOn(page: PdfPage, dict: PdfDict): Box | undefined {
  const rect = boxFromArray(dict.numbers("Rect"));

  return rect && page.matrix.inverse?.applyToBox(rect);
}

/** How the text of a field looks. */
export interface FieldStyle {
  /**
   * With several, each letter is written with the first one that has it. Defaults to Helvetica for
   * new fields
   */
  font?: FontChoice | readonly FontChoice[];
  /** In points, or `auto` to choose it so that the text fits. Defaults to `auto` for new fields */
  fontSize?: number | "auto";
  /** The color of the text. Defaults to black for new fields */
  color?: Color;
  /** The side that the text is at. Defaults to `left` for new fields */
  align?: FieldAlign;
}

/** Bits of `/Ff` (12.7.3.1, 12.7.4) */
export const Flag = {
  readOnly: 1 << 0,
  required: 1 << 1,
  multiline: 1 << 12,
  password: 1 << 13,
  staysOn: 1 << 14,
  radio: 1 << 15,
  pushButton: 1 << 16,
  dropdown: 1 << 17,
  editable: 1 << 18,
  multiple: 1 << 21,
  comb: 1 << 24,
  /** Radio buttons with the same state go on and off together */
  inUnison: 1 << 25,
} as const;

const ALIGNS = ["left", "center", "right"] as const;

const QUADDING = { left: 0, center: 1, right: 2 } satisfies Words<FieldAlign>;

/** The side that text is at, as files have it (12.7.3.3). Undefined if nobody says it, or not a side. */
export function quaddingOf(align: FieldAlign | undefined, reporter: Reporter): number | undefined {
  const side = wordOf(QUADDING, align, "align of a field", reporter);

  return side && QUADDING[side];
}

/** The text of a value, or the texts of several, to compare it with others. */
const plainOf = (value: PdfValue | undefined): unknown =>
  Array.isArray(value) ? value.map(textOf) : textOf(value);

/** A text in any of the ways that files have it. */
export function textOf(value: PdfValue | undefined): string | undefined {
  const target = deref(value);

  if (target instanceof PdfString || target instanceof PdfName) {
    return target.text;
  }

  if (target instanceof PdfStream) {
    return decodeText(decodeStream(target).data);
  }

  return typeof target === "number" ? String(target) : undefined;
}

/** A field of a form. */
export abstract class PdfField {
  /** What kind of field it is */
  abstract readonly type: string;
  /** What people filled in, or chose. Setting it changes what the field looks like. */
  abstract value: FieldValue;

  private override: readonly Font[] | undefined;

  /** @internal */
  constructor(
    /** @internal */
    readonly form: Form,
    /** @internal */
    readonly node: FieldNode,
  ) {}

  /** The full name, with a dot between its parts, such as `address.city`. */
  get name(): string {
    return this.node.name;
  }

  /** The object of the field, for what the functions do not cover. */
  get dict(): PdfDict {
    return this.node.chain[0];
  }

  /** Where it is. Empty for a field that is on no page. */
  get places(): readonly FieldPlace[] {
    const { objects } = this.form;

    return this.node.widgets.flatMap(dict => {
      const page = objects.pageOf(dict);

      return page && boxOn(page, dict) ? [placeOf(objects, dict, page)] : [];
    });
  }

  /** The name that people see, and hear from a screen reader. */
  get label(): string | undefined {
    return textOf(this.entry("TU"));
  }

  set label(value: string | undefined) {
    if (!canSet(value, "text or nothing", "label of a field", this.form.objects.context)) {
      return;
    }

    this.checkThere();
    this.dict.set("TU", value === undefined ? undefined : PdfString.ofText(value));
  }

  /** Whether viewers let nobody change the value. You still can. */
  get readOnly(): boolean {
    return this.has(Flag.readOnly);
  }

  set readOnly(value: boolean) {
    if (!canSet(value, "no text", "readOnly of a field", this.form.objects.context)) {
      return;
    }

    this.checkThere();
    this.setFlag(Flag.readOnly, value);

    for (const widget of this.node.widgets) {
      // Some viewers look only at this one
      if (!value && ((widget.number("F") ?? 0) & READ_ONLY) !== 0) {
        widget.set("F", (widget.number("F") ?? 0) & ~READ_ONLY);
      }
    }
  }

  /** Whether the form can only be sent with a value. */
  get required(): boolean {
    return this.has(Flag.required);
  }

  set required(value: boolean) {
    if (!canSet(value, "no text", "required of a field", this.form.objects.context)) {
      return;
    }

    this.checkThere();
    this.setFlag(Flag.required, value);
  }

  /** @internal Tell that nobody will see a change, because the field was removed. */
  checkThere(): void {
    const { index, objects } = this.form;

    if (!index.nodes.has(this.node)) {
      reportValue(
        objects.context,
        `The field "${this.name}" is not in the document anymore`,
        ". Nobody will see the change",
      );
    }
  }

  /** @internal Write with these fonts, of which the file knows only the first one. */
  useFonts(fonts: readonly Font[]): void {
    this.override = fonts.length > 0 ? fonts : undefined;
  }

  /** @internal Draw it with the value that it has. */
  abstract redraw(): void;

  /** @internal The same at one place only, which the field does not have to know yet. */
  abstract drawAt(widget: PdfDict): void;

  /** @internal Take the value of another field, also if it is none that somebody could choose here. */
  takeValue({ node }: PdfField, copy: (value: PdfValue) => PdfValue): void {
    for (const key of ["V", "I"]) {
      const value = valueIn(node.chain, key);

      this.dict.set(key, value === undefined ? undefined : copy(value));
    }

    this.redraw();
  }

  /** @internal What it goes back to when somebody empties the form. Undefined for nothing */
  get resetValue(): unknown {
    const value = plainOf(this.entry("DV"));

    return value === "" || (Array.isArray(value) && value.length === 0) ? undefined : value;
  }

  /** @internal Whether it goes back to the value that it has. */
  get hasResetValue(): boolean {
    return JSON.stringify(plainOf(this.entry("V"))) === JSON.stringify(plainOf(this.entry("DV")));
  }

  /** @internal Draw it after it got another style. */
  restyle(): void {
    this.redraw();
  }

  /** @internal An entry of the field, which can be in a field above it. */
  protected entry(key: string) {
    return valueIn(this.node.chain, key);
  }

  /** @internal */
  protected has(flag: number): boolean {
    return (this.flags & flag) !== 0;
  }

  /** @internal */
  protected setFlag(flag: number, value: boolean): void {
    this.dict.set("Ff", (value ? this.flags | flag : this.flags & ~flag) || undefined);
  }

  /** @internal Get what sets the value and draws the field. If it cannot be drawn, there is an error before that. */
  protected prepareWrite(
    value: PdfValue | undefined,
    content: (frame: Frame, widget: PdfDict) => Drawing,
  ): () => void {
    return this.prepareDrawing(content, {
      change: () => {
        this.dict.set("V", value);
        // The same text with its formatting, which viewers would go on to show
        this.dict.delete("RV");
      },
    });
  }

  /** @internal Get what changes something and draws the field. */
  protected prepareDrawing(
    content: (frame: Frame, widget: PdfDict) => Drawing,
    { change, widgets = this.node.widgets }: { change?: () => void; widgets?: readonly PdfDict[] },
  ): () => void {
    const { context } = this.form.objects;
    const drawings = widgets.map(widget => {
      const frame = readFrame(widget);

      return { widget, frame, content: content(frame, widget) };
    });

    return () => {
      this.form.change();
      change?.();

      for (const { widget, frame, content } of drawings) {
        setContent(context, widget, frame, content, !this.form.isOutdated);
      }
    };
  }

  /**
   * @internal Whether viewers show the text that it has with a formatting, or in letters that no font here has. What was
   * read can be written back, and drawing it again would lose that.
   */
  protected isOnlyInFile(text: string): boolean {
    const { widgets } = this.node;

    return (
      widgets.length > 0 &&
      widgets.every(widget => widget.dict("AP")) &&
      (this.entry("RV") !== undefined ||
        widgets.some(widget => !canWrite(this.lookFor(text, widget).fonts, text)))
    );
  }

  /** @internal How to write a text in one of the places. */
  protected lookFor(text: string, widget: PdfDict): FieldTextLook {
    const { objects, fonts } = this.form;
    const chain = widget === this.dict ? this.node.chain : [widget, ...this.node.chain];
    const { font, size, color } = objects.textStyleOf(chain);
    const align = valueIn(chain, "Q") ?? objects.dict?.number("Q");
    const own =
      this.override ?? [objects.fontNamed(font, widget)].filter(item => item !== undefined);

    return {
      fonts: chooseFonts(text, own, fonts),
      size,
      color,
      align: ALIGNS[typeof align === "number" ? align : 0] ?? "left",
    };
  }

  private get flags(): number {
    const flags = this.entry("Ff");

    return typeof flags === "number" ? flags : 0;
  }
}

/**
 * The size of the text in a field as files have it: 0 to choose one that fits (12.7.3.3).
 *
 * @param instead What it is if nobody has said something that can be
 */
export function fieldSizeOf(
  size: number | "auto" | undefined,
  reporter: Reporter,
  instead = 0,
): number {
  if (size === undefined) {
    return instead;
  }

  return size === "auto" || size === 0 ? 0 : textSizeOf(size, reporter, instead);
}
