import { READ_ONLY } from "../annotations/appearance";
import { writeDefaultAppearance } from "../annotations/default-appearance";
import type { DocumentContext } from "../document/context";
import { fontsFrom } from "../fonts/font";
import { type Color, colorOf } from "../graphics/color";
import { checkObject } from "../graphics/paint";
import { PdfStamp } from "../graphics/stamp";
import type { FontChoice } from "../graphics/text-layout";
import { validSize } from "../graphics/values";
import { reportValue } from "../syntax/errors";
import { type ChangeKind, changesOf, madeOf, type OnlyFor } from "../syntax/options";
import { type PdfDict, PdfString } from "../syntax/values";
import { type ButtonAction, writeAction } from "./button-action";
import {
  chainAt,
  changeForm,
  contentOf,
  type NewLook,
  prepareText,
  prepareWrite,
  setOn,
  setState,
} from "./draw-field";
import { alignOf, checkThere, type FieldValue, Flag, QUADDING, setEntry, setFlag } from "./field";
import { nameOfFont } from "./field-fonts";
import type { FieldAlign } from "./field-text";
import { prepareValue } from "./field-value";
import type { AnyField } from "./fields";
import { drawFrame } from "./frame";
import { type PdfButton, textFor, textOn } from "./push-button";
import type { PdfSignatureField } from "./signature-field";
import { setLook } from "./widget-look";

/** The kind of a field, as its `type` says it */
export type FieldType = AnyField["type"];

/** What the value of each kind can be. `null` is for nothing */
interface FieldValues {
  text: string | null;
  checkbox: boolean | null;
  radio: string | null;
  dropdown: string | null;
  list: string | readonly string[] | null;
  button: never;
  signature: never;
}

/** What fits all of these kinds. So nothing does as long as nobody knows which one of them it is */
type ValueFor<T extends FieldType> = (
  T extends FieldType ? (value: FieldValues[T]) => void : never
) extends (value: infer V) => void
  ? V
  : never;

/** What to change of a field. What you leave out stays as it is. */
export interface FieldChanges<T extends FieldType = FieldType> {
  /**
   * What is filled in, or chosen: a text, `true` or `false` for a check box, or the value of an option. A list with several
   * is for list boxes. With `null`, the field is empty. Buttons and fields for a signature have none
   */
  value?: ValueFor<T> | undefined;
  /** The name that people see, and hear from a screen reader. With `null`, that is the name of the field */
  label?: string | null | undefined;
  /** Whether viewers let nobody change the value. You still can */
  readOnly?: boolean | undefined;
  /** Whether the form can only be sent with a value */
  required?: boolean | undefined;
  /** The font of the text. With several, each letter is written with the first one that has it. Check boxes and radio buttons have none */
  font?:
    | OnlyFor<"text" | "dropdown" | "list" | "button", T, FontChoice | readonly FontChoice[]>
    | undefined;
  /** In points, or `auto` to choose it so that the text or the sign fits. Not for a signature */
  fontSize?: OnlyFor<Exclude<FieldType, "signature">, T, number | "auto"> | undefined;
  /** The color of the text or the sign. Not for a signature */
  color?: OnlyFor<Exclude<FieldType, "signature">, T, Color> | undefined;
  /** The side that the text is at, in fields for text and with options */
  align?: OnlyFor<"text" | "dropdown" | "list", T, FieldAlign> | undefined;
  /**
   * What is written on a button. It takes the place of a drawing, but not if it is written there already. If screen
   * readers say the same as is written there, they go on to do so: the `label` changes too
   */
  text?: OnlyFor<"button", T, string> | undefined;
  /**
   * What happens when somebody presses a button, such as `{ type: "SubmitForm", url: "https://…" }`. With `null`, nothing
   * does. One that Kradat does not know is reported, and changes nothing
   */
  action?: OnlyFor<"button", T, ButtonAction | null> | undefined;
  /**
   * A drawing of `createStamp()` to show on a button instead of its text, or in a field for a signature before it is
   * signed. It becomes as large as the field is. With `null`, a button shows its text again, and a field for a signature
   * nothing. A button cannot get a drawing and a `text` at the same time
   */
  stamp?: OnlyFor<"button" | "signature", T, PdfStamp | null> | undefined;
}

const AS_BEFORE = ". It stays as it was";

/** The same without the types, for all kinds. The value is apart, because a wrong one is an error in any case */
interface Changes {
  label?: string | null;
  readOnly?: boolean;
  required?: boolean;
  font?: FontChoice | readonly FontChoice[];
  fontSize?: number | "auto";
  color?: Color;
  align?: FieldAlign;
  text?: string;
  action?: ButtonAction | null;
  stamp?: PdfStamp | null;
}

const KINDS: { readonly [name in keyof Changes]-?: ChangeKind } = {
  ...{ label: "text or nothing", readOnly: "no text", required: "no text" },
  ...{ font: "any", fontSize: "any", color: "any", align: "text" },
  ...{ text: "text", action: "any or nothing", stamp: "any or nothing" },
};

const WITH_TEXT: readonly FieldType[] = ["text", "dropdown", "list"];

/** What only some kinds of fields have */
const ONLY_FOR: ReadonlyArray<readonly [name: keyof Changes, kinds: readonly FieldType[]]> = [
  ["font", [...WITH_TEXT, "button"]],
  ["fontSize", [...WITH_TEXT, "button", "checkbox", "radio"]],
  ["color", [...WITH_TEXT, "button", "checkbox", "radio"]],
  ["align", WITH_TEXT],
  ["text", ["button"]],
  ["action", ["button"]],
  ["stamp", ["button", "signature"]],
];

/**
 * Change a field: its value, how it looks, and what a button does. What you leave out stays as it is, and `null` takes
 * something away. If the value cannot be, that is an error, and nothing changes.
 *
 * @param field One of any kind, such as from `getField()` or `getTextField()`. Its `type` says what it can have
 *
 * @example
 * k.updateField(k.getTextField(pdf, "name"), { value: "Mali", readOnly: true });
 */
export function updateField<T extends FieldType>(
  field: Extract<AnyField, { type: T }>,
  changes: FieldChanges<T>,
): void {
  const { form, name } = field;
  const { context } = form.objects;
  const given = changesOf<Changes>(changes, KINDS, `the field "${name}"`, context);
  const { value } = changes as { value?: FieldValue | null };
  // All that can be wrong comes first, so that nothing changes then
  const steps = [
    ...prepareLook(field, withoutWrong(field, given), value),
    ...prepareAction(field, given.action),
    ...prepareFlags(field, given),
  ];

  if (steps.length > 0) {
    checkThere(field);
    steps.forEach(step => step());
  }
}

/** Leave out what a field cannot have, and tell it. */
function withoutWrong(field: AnyField, changes: Changes): Changes {
  const { context } = field.form.objects;
  const { stamp } = changes;

  for (const [name, kinds] of ONLY_FOR) {
    if (changes[name] !== undefined && !kinds.includes(field.type)) {
      const hint =
        name === "text" && WITH_TEXT.includes(field.type) ? '. Its text is its "value"' : "";

      reportValue(
        context,
        `The field "${field.name}" is a ${field.type}, which has no "${name}"${hint}`,
        AS_BEFORE,
      );
      delete changes[name];
    }
  }

  if (stamp !== undefined && field.type === "signature" && field.isSigned) {
    reportValue(context, `The field "${field.name}" is signed already`, AS_BEFORE);
    delete changes.stamp;
  } else if (stamp && changes.text !== undefined) {
    reportValue(
      context,
      `The button "${field.name}" can show a text or a stamp, and not both`,
      AS_BEFORE,
    );
    delete changes.text;
    delete changes.stamp;
  }

  // What was read can be written back. A drawing would be gone otherwise
  if (field.node.widgets.every(widget => textOn(widget) === changes.text)) {
    delete changes.text;
  }

  return changes;
}

type Steps = ReadonlyArray<() => void>;

/** What changes how a field looks. The value is a part of that. */
function prepareLook(field: AnyField, changes: Changes, value: FieldValue | null): Steps {
  const style = prepareStyle(field, changes);
  const look = style?.look;
  const steps = style ? [style.write] : [];

  if (value !== undefined) {
    steps.push(prepareValue(field, value ?? undefined, look));
  }

  if (field.type === "button" || field.type === "signature") {
    steps.push(...prepareFace(field, changes, look));
  } else if (value === undefined && look) {
    steps.push(
      field.type === "checkbox" || field.type === "radio"
        ? () => setState(field, field.state, true)
        : prepareWrite(field, field.entry("V"), contentOf(field, look)),
    );
  }

  return steps;
}

/** What a button or a field for a signature shows. */
function prepareFace(
  field: PdfButton | PdfSignatureField,
  { text, stamp: wanted }: Changes,
  look: NewLook | undefined,
): Steps {
  const { form, node } = field;
  const stamp = stampFrom(wanted, form.objects.context);

  if (stamp) {
    return [prepareStamp(field, stamp)];
  }

  if (field.type === "signature") {
    return stamp === null
      ? [() => node.widgets.forEach(widget => widget.set("AP", undefined))]
      : [];
  }

  // The others have a picture, which only goes with another text, or if nobody wants it anymore
  const withText = node.widgets.filter(widget => !widget.dict("AP") || textOn(widget));

  return text !== undefined || stamp === null
    ? [prepareText(field, { text, look, isAlone: true })]
    : look
      ? [prepareText(field, { look, widgets: withText })]
      : [];
}

/** How the text or the sign looks. Undefined if nothing changes that. */
function prepareStyle(
  field: AnyField,
  { font, fontSize, color: wanted, align: side }: Changes,
): { look: NewLook; write: () => void } | undefined {
  const { objects } = field.form;
  const { context } = objects;
  const fonts = fontsFrom(font, context);
  const color =
    wanted === undefined ? undefined : (colorOf(wanted, context, AS_BEFORE) ?? undefined);
  const size = fontSize === "auto" || fontSize === 0 ? 0 : validSize(fontSize, context, AS_BEFORE);
  const align = alignOf(side, context, AS_BEFORE);

  if (fonts.length === 0 && color === undefined && size === undefined && align === undefined) {
    return undefined;
  }

  return {
    look: { ...(fonts.length > 0 && { fonts }), size, color, align },
    write: () => {
      const { dict, node } = field;
      const [first] = fonts;
      const name = first && nameOfFont(objects, first);

      if (first) {
        field.fonts = fonts;
      }

      // Each place can have a look of its own, which stays but for what is new
      for (const place of new Set([dict, ...node.widgets])) {
        const now = objects.textStyleOf(chainAt(field, place));

        place.set(
          "DA",
          writeDefaultAppearance(
            { font: name ?? now.font, size: size ?? now.size, color: color ?? now.color },
            context,
          ),
        );

        if (align !== undefined) {
          place.set("Q", QUADDING[align]);
        }
      }
    },
  };
}

/** A stamp that can be drawn here. */
function stampFrom(
  stamp: PdfStamp | null | undefined,
  context: DocumentContext,
): PdfStamp | null | undefined {
  if (stamp === undefined || stamp === null) {
    return stamp;
  }

  // Without TypeScript, it can be anything
  if (!(stamp instanceof PdfStamp)) {
    reportValue(context, "Not a stamp: make one with createStamp()", AS_BEFORE);

    return undefined;
  }

  checkObject({ context }, stamp.ref);

  return stamp;
}

/** A drawing in place of the text, as large as the field is. */
function prepareStamp(field: PdfButton | PdfSignatureField, stamp: PdfStamp): () => void {
  const { form, node } = field;
  const { context } = form.objects;

  return () => {
    if (field.type === "signature") {
      node.widgets.forEach(widget => setLook(context, widget, stamp));

      return;
    }

    changeForm(form);

    for (const widget of node.widgets) {
      // Also for programs that draw it themselves (Table 189)
      const text = widget.dict("MK")?.get("CA") ?? undefined;

      // The text is not shown then, and there again without the drawing
      setOn(widget, { CA: text, I: setLook(context, widget, stamp, drawFrame), TP: 1 });
    }
  };
}

/** What happens when somebody presses a button. */
function prepareAction(field: AnyField, action: ButtonAction | null | undefined): Steps {
  const { form, node } = field;
  const entry = madeOf(action, wanted =>
    writeAction(wanted, form.objects.context, ". It does what it did before"),
  );

  return entry === undefined
    ? []
    : [
        () => {
          changeForm(form);
          node.widgets.forEach(widget => widget.set("A", entry ?? undefined));
        },
      ];
}

/** What a field says about itself. */
function prepareFlags(field: AnyField, { label, readOnly, required, text }: Changes): Steps {
  const { form, node } = field;
  const [first = field.dict] = node.widgets;
  // Screen readers go on to say what is written on a button, also after a drawing was there
  const isRead = field.type === "button" && text !== undefined && field.label === textFor(first);
  const name = label === undefined && isRead ? text || null : label;

  if (name === undefined && required === undefined && readOnly === undefined) {
    return [];
  }

  return [
    // Viewers that know the old format of forms would take all of this from there
    () => form.objects.dropXfa(),
    ...(name === undefined
      ? []
      : [
          () =>
            setEntry(field, "TU", name ? PdfString.ofText(name) : undefined, PdfString.ofText("")),
        ]),
    ...(required === undefined ? [] : [() => setFlag(field, Flag.required, required)]),
    ...(readOnly === undefined
      ? []
      : [
          () => {
            setFlag(field, Flag.readOnly, readOnly);

            for (const widget of node.widgets) {
              const flags = widget.number("F") ?? 0;

              // Some viewers look only at this one
              if (!readOnly && (flags & READ_ONLY) !== 0) {
                widget.set("F", flags & ~READ_ONLY);
              }
            }
          },
        ]),
  ];
}
