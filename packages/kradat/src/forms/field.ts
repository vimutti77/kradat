import { drawAppearance, READ_ONLY } from "../annotations/appearance";
import { writeDefaultAppearance } from "../annotations/default-appearance";
import type { PdfPage } from "../document/page";
import { Font } from "../fonts/font";
import { standardFontName } from "../fonts/standard-14";
import type { Color } from "../graphics/color";
import { type Box, boxFromArray } from "../graphics/matrix";
import type { Tag } from "../graphics/tags";
import type { FontChoice } from "../graphics/text-layout";
import { textSizeOf } from "../graphics/values";
import { PdfError, type Reporter } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { decodeText } from "../syntax/text-string";
import { deref, PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import type { Drawing, FieldAlign, FieldTextLook } from "./field-text";
import { type FieldNode, type FormObjects, valueIn } from "./form-objects";
import { type Frame, readFrame } from "./frame";
import { drawButton, type MarkLook, markOfCode } from "./marks";
import { setContent } from "./widget-look";

/** What a field can have as its value, see the classes of the fields. */
export type FieldValue = string | boolean | readonly string[] | undefined;

/** A place where a field is on a page. The same field can be in several places. */
export interface FieldPlace {
  /** The page that it is on */
  readonly page: PdfPage;
  /** Where it is on the page */
  readonly box: Box;
  /** The object of the place, for what this does not cover */
  readonly dict: PdfDict;
}

/** How the text of a field looks. */
export interface FieldStyle {
  /**
   * With several, each letter is written with the first one that has it. Defaults to Helvetica for
   * new fields
   */
  font?: FontChoice | readonly FontChoice[];
  /** In points, or `auto` to choose it so that the text fits. Defaults to `auto` for new fields */
  size?: number | "auto";
  /** The color of the text. Defaults to black for new fields */
  color?: Color;
  /** The side that the text is at. Defaults to `left` for new fields */
  align?: FieldAlign;
}

/** What fields need to know of their form */
export interface FieldContext {
  readonly objects: FormObjects;
  /** Fonts for letters that the font of a field does not have */
  readonly fonts: readonly FontChoice[];
  /** Whether the file says that its fields do not look as they should */
  readonly isOutdated: boolean;
  /** Called before something changes */
  change(): void;
  /** Called after a field was removed */
  removed(node: FieldNode): void;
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
} as const;

const ALIGNS = ["left", "center", "right"] as const;

/** What fields are that nobody can fill in any more. All others show a text (Table 348) */
const ROLES: Record<string, string> = { button: "pb", checkbox: "cb", radio: "rb" };

const toFont = (font: FontChoice): Font => (typeof font === "string" ? Font.standard(font) : font);

/** The fonts of a style, of which there can be one or several. */
export const fontsOf = ({ font = [] }: FieldStyle): readonly Font[] =>
  typeof font === "string" || font instanceof Font ? [toFont(font)] : font.map(toFont);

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
    protected readonly form: FieldContext,
    /** @internal */
    public node: FieldNode,
  ) {}

  /** The full name, with a dot between its parts, such as `address.city`. */
  get name(): string {
    return this.node.name;
  }

  /** The object of the field, for what this class does not cover. */
  get dict(): PdfDict {
    return this.node.chain[0];
  }

  /** Where it is. Empty for a field that is on no page. */
  get places(): FieldPlace[] {
    return this.node.widgets.flatMap(dict => {
      const page = this.form.objects.pageOf(dict);
      const rect = boxFromArray(dict.numbers("Rect"));
      const box = rect && page?.matrix.inverse?.applyToBox(rect);

      return page && box ? [{ page, box, dict }] : [];
    });
  }

  /** The name that people see, and hear from a screen reader. */
  get label(): string | undefined {
    return textOf(this.entry("TU"));
  }

  set label(value: string | undefined) {
    this.dict.set("TU", value === undefined ? undefined : PdfString.ofText(value));
  }

  /** Whether viewers let nobody change the value. You still can. */
  get readOnly(): boolean {
    return this.has(Flag.readOnly);
  }

  set readOnly(value: boolean) {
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
    this.setFlag(Flag.required, value);
  }

  /** Write the text in another way. What you leave out stays as it is. */
  setStyle(style: FieldStyle): void {
    const { size, color, align } = style;
    const fonts = fontsOf(style);
    const { objects } = this.form;
    const look = objects.textStyleOf(this.node.chain);

    this.form.change();

    if (fonts.length > 0) {
      this.useFonts(fonts);
      look.font = objects.nameOfFont(fonts[0]);
    }

    const source = writeDefaultAppearance(
      {
        ...look,
        size: fieldSizeOf(size ?? look.size, objects.context),
        color: color ?? look.color,
      },
      objects.context,
    );

    for (const dict of new Set([this.dict, ...this.node.widgets])) {
      dict.set("DA", source);

      if (align) {
        dict.set("Q", ALIGNS.indexOf(align) || undefined);
      }
    }

    this.redraw();
  }

  /** @internal Write with these fonts, of which the file knows only the first one. */
  useFonts(fonts: readonly Font[]): void {
    this.override = fonts.length > 0 ? fonts : undefined;
  }

  /** Remove the field from the document. */
  remove(): void {
    this.form.change();
    this.form.objects.remove(this.node);
    this.form.removed(this.node);
  }

  /** Make what the field looks like a part of the page, and remove the field. */
  flatten(): void {
    for (const { page, dict } of this.finish()) {
      drawAppearance(page, dict, () => this.flatTag(dict));
    }

    this.remove();
  }

  /** @internal Make sure that the file says how it looks, also without a form. Gives where it is. */
  finish(): FieldPlace[] {
    this.form.change();

    // Some files leave it to the viewer how they look
    if (this.node.widgets.some(widget => !widget.dict("AP"))) {
      this.redraw();
    }

    const resources = this.form.objects.dict?.raw("DR");

    const { places } = this;

    for (const { dict } of places) {
      const look = dict.dict("AP")?.get("N");

      if (look instanceof PdfStream && resources && !look.dict.has("Resources")) {
        // The form has them for all of its fields, but will be gone
        look.dict.set("Resources", resources);
      }
    }

    return places;
  }

  /** @internal What a place is for screen readers when it is a part of the page (14.8.5.6) */
  flatTag(widget: PdfDict): Tag {
    const { tags } = this.form.objects.context;

    if (!tags) {
      return "Artifact";
    }

    const tag = tags.tagOf(widget);
    const role = ROLES[this.type] ?? "tv";
    const isOn = widget.name("AS") !== "Off";

    if (tag.dict.name("S") === "Form") {
      tag.dict.set(
        "A",
        new PdfDict({
          O: PdfName.of("PrintField"),
          Role: PdfName.of(role),
          checked: role === "tv" || role === "pb" ? undefined : PdfName.of(isOn ? "on" : "off"),
          Desc: this.label === undefined ? undefined : PdfString.ofText(this.label),
        }),
      );
    }

    return tag;
  }

  /** @internal Draw it with the value that it has. */
  abstract redraw(): void;

  /** An entry of the field, which can be in a field above it. */
  protected entry(key: string) {
    return valueIn(this.node.chain, key);
  }

  protected has(flag: number): boolean {
    return (this.flags & flag) !== 0;
  }

  protected setFlag(flag: number, value: boolean): void {
    this.dict.set("Ff", (value ? this.flags | flag : this.flags & ~flag) || undefined);
  }

  /** Set the value and draw the field, or do nothing of that if it cannot be drawn. */
  protected write(
    value: PdfValue | undefined,
    content: (frame: Frame, widget: PdfDict) => Drawing,
  ) {
    this.draw(content, {
      change: () => {
        this.dict.set("V", value);
        // The same text with its formatting, which viewers would go on to show
        this.dict.delete("RV");
      },
    });
  }

  /** Change something and draw the field, or do nothing of that if it cannot be drawn. */
  protected draw(
    content: (frame: Frame, widget: PdfDict) => Drawing,
    { change, widgets = this.node.widgets }: { change: () => void; widgets?: readonly PdfDict[] },
  ) {
    const { context } = this.form.objects;
    const drawings = widgets.map(widget => {
      const frame = readFrame(widget);

      return { widget, frame, content: content(frame, widget) };
    });

    this.form.change();
    change();

    for (const { widget, frame, content } of drawings) {
      setContent(context, widget, frame, content, !this.form.isOutdated);
    }
  }

  /** How to write a text in one of the places. */
  protected lookFor(text: string, widget: PdfDict): FieldTextLook {
    const { objects, fonts } = this.form;
    const chain = widget === this.dict ? this.node.chain : [widget, ...this.node.chain];
    const { font, size, color } = objects.textStyleOf(chain);
    const align = valueIn(chain, "Q") ?? objects.dict?.number("Q");
    const own =
      this.override ?? [objects.fontNamed(font, widget)].filter(item => item !== undefined);

    return {
      fonts: chooseFonts(text, own, fonts.map(toFont)),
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

/** The size of the text in a field as files have it: 0 to choose one that fits (12.7.3.3) */
export const fieldSizeOf = (size: number | "auto", reporter: Reporter): number =>
  size === "auto" || size === 0 ? 0 : textSizeOf(size, reporter);

/** The fonts for a text: those of the field, then others for what these do not have. */
function chooseFonts(text: string, own: readonly Font[], others: readonly Font[]): readonly Font[] {
  if (own.length > 0 && Array.from(text).every(char => own.some(font => font.supports(char)))) {
    return own;
  }

  const [first] = own;
  const similar = Font.standard((first && standardFontName(first.name)) ?? "Helvetica");
  // A font with only some of its letters would stand out in the middle of a word
  const complete = own.filter(
    font => font.bytes !== undefined || font.missing("AEaeno09").length === 0,
  );

  return [...complete, ...others, similar];
}
