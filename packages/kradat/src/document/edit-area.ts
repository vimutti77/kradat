/** Takes everything out of the content of a page that is in some parts of it. */

import type { PdfFont } from "../fonts/read-font";
import { blankImage, COPIES } from "../graphics/blank-image";
import { ContentWriter, Resources } from "../graphics/content";
import type { DrawingContext } from "../graphics/context";
import { cutPath, type PathStep } from "../graphics/cut-path";
import { type Box, boxAround, boxFromArray, Matrix, type Point } from "../graphics/matrix";
import type { Region } from "../graphics/region";
import { type TaggedPart, WORDS } from "../graphics/tags";
import { nameOf, resourcesOf } from "../graphics/walk-content";
import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import {
  deref,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { ContentEditor, type OpenMark, spacingOf } from "../text/edit-content";
import { isBlank, isMark } from "../text/letters";
import type { Quad } from "../text/page-text";
import { type FontCache, type PlacedGlyph, type ReadOptions, sizeOf } from "../text/read-glyphs";
import { markOf } from "./page-content";
import { looksOn, usedResources } from "./used-resources";

/** What was taken out of a page */
export interface AreaChanges {
  /** Objects that are not drawn there anymore, with what is drawn in their place */
  readonly replaced: Map<PdfDict, PdfRef | undefined>;
  /** Properties of marks with words that can say what is gone */
  readonly words: Set<PdfDict>;
  /** The objects that are new, by their dictionaries */
  readonly copies: Map<PdfDict, PdfRef>;
  /** Of the page and of objects: the numbers of parts with tags that have less now, or nothing */
  readonly parts: Array<{
    owner: PdfDict;
    /** What is on the page instead of the owner. For the page, that is itself */
    heir: PdfDict;
    cut: ReadonlySet<number>;
    lost: ReadonlySet<number>;
  }>;
  /** Parts that are new, because something is read in the middle of what was one before. In the order to add them */
  readonly added: Array<{ part: TaggedPart; after: TaggedPart }>;
  /** Behind which part to read what is written on an area. Text says more about that than a picture behind it */
  readonly places: Map<Place, TaggedPart & { isText: boolean }>;
  /** A number that no part on the page has yet, also in its objects */
  nextNumber: number;
}

/** The parts of an area, such as one for each line of a text */
export type Place = readonly Quad[];

/** What is left of some content */
interface AreaContent {
  content: Uint8Array;
  resources: PdfDict;
  /** For an object that was in one part, and now has several itself: the last one of them */
  last?: TaggedPart;
}

interface AreaOptions extends ReadOptions {
  fonts: FontCache;
  region: Region;
  context: DrawingContext;
  changes: AreaChanges;
  /** The areas that something is written on, to be read where it is. Undefined if nobody needs to know */
  labels?: ReadonlyMap<Quad, Place>;
  /** For an object: the part that it is drawn in */
  part?: TaggedPart;
}

/** A mark, and where the operator is that begins it */
interface AreaMark extends OpenMark {
  start: number;
  end: number;
  tag: PdfValue;
  properties: PdfDict | undefined;
  /** For one without a number: the operator as it was, to begin the same mark once more */
  source?: { operator: string; operands: readonly PdfValue[]; start: number; end: number };
  /** Whether it began in the text that is open now */
  isInText: boolean;
  /** The part that it is, if that is new */
  added?: TaggedPart;
  /** Whether it is for all of an object that had no parts of its own. Nothing in the content ends it */
  isAround?: boolean;
}

/** Forms can be in each other. No viewer shows more than this */
const MAX_DEPTH = 24;
/** How many bytes of forms and patterns to read. A few can use each other many times */
const MAX_FORM_BYTES = 1 << 28;
/** What each of them counts at least */
const MIN_FORM_BYTES = 1 << 12;
/** What of a glyph has to be free: letters of the lines above and below reach into the area */
const CORE = { from: 0.1, to: 0.9, bottom: 0.1, top: 0.6 };
/** How far a sign without a width can be away from the end of its letter, and half of what is looked at instead */
const SIGN = { away: 0.15, half: 0.1 };
/** From this mode on, letters cut off what comes after them (9.3.6) */
const CLIPS = 4;
/** Operators that close the path before they draw it, and what does the same after that */
const CLOSING: Record<string, string> = { s: "S", b: "B", "b*": "B*" };
/** Operators for the colors of areas and of lines (table 74) */
const COLORS: Record<string, "fill" | "stroke"> = {
  ...{ g: "fill", rg: "fill", k: "fill", cs: "fill", sc: "fill", scn: "fill" },
  ...{ G: "stroke", RG: "stroke", K: "stroke", CS: "stroke", SC: "stroke", SCN: "stroke" },
};

/** A color that is a pattern, and what sets it */
interface PatternColor {
  name: string;
  pattern: PdfStream;
  operator: string;
  /** Numbers that some patterns need for their color */
  tint: readonly PdfValue[];
  /** The one that is set in what is written, if there is one already */
  active?: string;
}

type Patterns = Partial<Record<"fill" | "stroke", PatternColor>>;

/** A pattern that is repeated more often in a shape shows the same outside of the area */
const MAX_TILES = 4;

/** To which side of the line the letters of a font go */
interface Way {
  isUp: boolean;
  isGuess?: boolean;
}

/** How many glyphs to look at */
const MAX_DRAWINGS = 32;
/** The start of a glyph, with its box (table 113) */
const BOX = /^\s*(?:[-+.\d]+\s+){3}([-+.\d]+)\s+[-+.\d]+\s+([-+.\d]+)\s+d1\b/;

/**
 * Type 3 fonts are drawings, and some have all of them upside down, for text that is mirrored. The box
 * of the font would say it for all glyphs, but it is often wrong
 */
function wayOfDrawings(font: PdfDict): Way {
  const scale = font.numbers("FontMatrix")?.[3] ?? 1;
  let middle = 0;

  for (const [, value] of font.dict("CharProcs")?.entries().slice(0, MAX_DRAWINGS) ?? []) {
    const glyph = deref(value);

    if (glyph instanceof PdfStream) {
      const start = String.fromCharCode(...decodeStream(glyph).data.subarray(0, 200));
      const [, low, high] = BOX.exec(start) ?? [];

      middle += (Number(low) || 0) + (Number(high) || 0);
    }
  }

  return middle === 0 ? { isUp: scale > 0, isGuess: true } : { isUp: middle * scale > 0 };
}

/** An operator that waits until the path is drawn */
interface Step extends PathStep {
  start: number;
  end: number;
}

/** What the editors of a page know together */
class Shared {
  /** How many bytes of forms and patterns they have read */
  bytes = 0;
  /** Whether somebody knows that it is too much */
  isTold = false;
  /** The forms and patterns that are being edited, each in the one before it */
  readonly open = new Set<PdfDict>();
  readonly ways = new Map<PdfFont, Way>();
}

/** Edits a page, or an object that it draws. Each one needs an editor of its own. */
export class AreaEditor extends ContentEditor<AreaMark> {
  private isChanged = false;
  /** Whether nothing is left that somebody could see */
  private isEmpty = true;
  /** Numbers of parts with tags that have less now, but not nothing */
  private readonly cutMarks = new Set<number>();
  /** Operators that begin a mark, and what is written for them */
  private readonly begins: Array<{ start: number; end: number; bytes: Uint8Array }> = [];
  private steps: Step[] = [];
  private operands: readonly PdfValue[] = [];
  protected override readonly isExact = true;
  /** Whether letters that cut other things off are gone, and whether there are no others */
  private clip = { isCut: false, isEmpty: true };
  /** Where the last letter ends, and whether it is gone. Signs above and below it go together with it */
  private last: Point & { isGone: boolean } = { x: Infinity, y: Infinity, isGone: false };
  /** The patterns that areas and lines are drawn with */
  private patterns: Patterns = {};
  private readonly savedPatterns: Patterns[] = [];
  /** The names of patterns without what is in the area, by what is in there. Nothing if it is nothing */
  private readonly cutPatterns = new Map<string, string | undefined>();
  /** From the content to the page, before it changes that itself */
  private base = Matrix.identity;
  private isInText = false;
  /** The page, or the object that is edited, and what is there instead of it when it is done */
  private owner = new PdfDict();
  private heir = this.owner;
  /** The last one of the parts that an object has now which was in one part before */
  private lastPart: TaggedPart | undefined;
  private readonly own: PdfDict;
  private readonly names: Resources;

  constructor(
    private readonly area: AreaOptions,
    private readonly level = 0,
    private readonly shared = new Shared(),
  ) {
    super(area);
    // Viewers show nothing without a font, but others can read it. So it needs a place, too
    this.state = { ...this.state, font: area.fonts.get() };
    this.own = area.resources.clone();

    for (const kind of ["XObject", "ExtGState", "Pattern"]) {
      // Others can have the same dictionary
      this.own.set(kind, area.resources.dict(kind)?.clone());
    }

    this.names = new Resources(this.own);
  }

  /** Everything counts, also what is hidden now. Some is only shown while a layer is hidden (8.11.2.2) */
  protected override get isHidden(): boolean {
    return false;
  }

  /**
   * Take the parts out. Gives nothing if there is nothing in them.
   *
   * @param heir For an object: the dictionary of the one that gets what is left
   */
  apply(
    content: Uint8Array,
    matrix: Matrix,
    owner: PdfDict,
    heir = owner,
  ): AreaContent | undefined {
    const { changes, context, labels, resources } = this.area;

    Object.assign(this, { base: matrix, owner, heir });

    if (labels && context.tags) {
      changes.nextNumber = Math.max(
        changes.nextNumber,
        context.tags.knownParentsOf(owner)?.length ?? 0,
      );
    }

    this.edit(content, resources, matrix);

    if (!this.isChanged) {
      return undefined;
    }

    // Those of damaged files can be open still, and those around an object are
    this.closeMarks(this.openMarks.length);
    changes.parts.push({ owner, heir, cut: this.cutMarks, lost: this.lostMarks });

    const written = this.withBegins(this.out.bytes);

    return {
      content: written,
      resources: usedResources({ content: written, parts: looksOn(owner) }, this.own),
      last: this.lastPart,
    };
  }

  /** What is written, with the marks that begin in another way. */
  private withBegins(content: Uint8Array): Uint8Array {
    if (this.begins.length === 0) {
      return content;
    }

    const out = new ContentWriter();
    let at = 0;

    for (const { start, end, bytes } of this.begins.sort(
      // What is around all of it begins before what is at the start of it
      (a, b) => a.start - b.start || a.end - b.end,
    )) {
      out.raw(content.subarray(at, start)).raw(bytes);
      at = end;
    }

    return out.raw(content.subarray(at)).bytes;
  }

  protected override run(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const place = [resources, start, end] as const;

    this.operands = operands;

    switch (this.kindOf(operator)) {
      case "path":
        this.steps.push({ operator, operands, start, end });

        return;
      case "paint":
        this.paint(operator, ...place);

        return;
      case "text":
        this.cutText(operator, operands, ...place);

        return;
      default:
    }

    switch (operator) {
      case "BT":
        this.keep(operator, start, end);
        super.run(operator, operands, ...place);
        this.clip = { isCut: false, isEmpty: true };
        this.isInText = true;
        this.openMarks.forEach(mark => (mark.isInText = false));
        break;
      case "ET":
        this.keep(operator, start, end);
        this.isInText = false;

        if (this.clip.isCut && this.clip.isEmpty) {
          // Letters that cut other things off. Without any of them, all of that would be there (9.4.1)
          this.out.raw("\n0 0 0 0 re W n");
        }

        break;
      case "W":
      case "W*":
        this.steps.push({ operator, operands, start, end });
        break;
      case "BMC":
      case "BDC":
        super.run(operator, operands, ...place);
        this.beginMark(operator, operands, ...place);
        break;
      case "EMC":
        super.run(operator, operands, ...place);

        // In a damaged object, it can end nothing
        if (!this.openMarks.at(-1)?.isAround) {
          this.finishMark([start, end]);
        }

        break;
      case "DP":
        this.keepPoint(operands, ...place);
        break;
      case "Do":
        this.drawAny(operands, ...place);
        break;
      case "BI":
        this.inlineImage(operands[0], ...place);
        break;
      case "gs":
        super.run(operator, operands, ...place);
        this.useState(operands, ...place);
        break;
      case "sh":
        this.keep(operator, start, end);
        this.tellMark(true, false);
        break;
      default:
        super.run(operator, operands, ...place);

        if (!this.setPattern(operator, operands, resources)) {
          this.keep(operator, start, end);
        }
    }
  }

  /** Keep an operator, but not what somebody wrote next to it. */
  protected override keep(
    operator: string,
    start: number,
    end: number,
    operands: readonly PdfValue[] = this.operands,
  ): void {
    const source = this.source(start, end);

    if (!source.includes(PERCENT)) {
      super.keep(operator, start, end);
    } else if (operator === "BI") {
      super.keep(operator, start + lengthOfComments(source), end);
    } else {
      const { out } = this;

      out.raw("\n");
      operands.forEach(operand => out.value(operand));
      out.op(operator);
    }
  }

  protected override tellMark(stays: boolean, isCut: boolean): void {
    this.isEmpty &&= !stays;
    super.tellMark(stays, isCut);
  }

  private change(stays: boolean): void {
    this.isChanged = true;
    this.tellMark(stays, true);
  }

  /** The innermost part with a tag */
  private get part(): TaggedPart | undefined {
    const { area, owner } = this;
    const mark = this.openMarks.findLast(({ number }) => number !== undefined);

    return mark?.number === undefined
      ? area.part
      : (mark.added ?? {
          owner,
          number: mark.number,
          element: area.context.tags?.elementOf(owner, mark.number),
        });
  }

  /** The areas that had something of a shape, if nobody knows yet where to read what is written on them. */
  private newPlacesAt(shape: readonly Point[], isText: boolean): Place[] {
    const { region, changes, labels, context } = this.area;

    if (!labels || !context.tags) {
      return [];
    }

    const places = new Set(region.partsAt(shape).map(quad => labels.get(quad)));

    return [...places]
      .filter(place => place !== undefined)
      .filter(place => {
        const known = changes.places.get(place);

        return !known || (isText && !known.isText);
      });
  }

  /** Read what is written on areas here: behind what was before it, and in front of what comes now. */
  private readHere(places: readonly Place[], isText: boolean): void {
    const part = places.length > 0 ? this.divide() : undefined;

    if (part) {
      places.forEach(place => this.area.changes.places.set(place, { ...part, isText }));
    }
  }

  /**
   * End the innermost part with a tag here, and begin another one of the same element, for something to be read
   * between them. Gives the first of them. It stays as it is if that cannot be.
   *
   * @param object What to draw between them, if that has parts itself now, and the last one of these
   */
  private divide(object?: { draw: () => void; last: TaggedPart }): TaggedPart | undefined {
    const { openMarks, part } = this;
    const { context } = this.area;
    const at = openMarks.findLastIndex(({ number }) => number !== undefined);
    const marks = openMarks.slice(Math.max(at, 0));
    const canDivide = part?.element !== undefined && context.tags?.canDivide(part.element);
    // Marks that began before a text have to end after it (14.6.1)
    const endsText = this.isInText && (at < 0 || marks.some(mark => !mark.isInText));
    const distance = endsText ? this.distanceInLine : 0;

    if (!canDivide || distance === undefined) {
      if (canDivide) {
        const message = "Kradat cannot split a text that is used as a clip";

        context.warn(
          new PdfError("tags", message),
          [message],
          ". Screen readers read the text on the redacted area after the whole text",
        );
      }

      object?.draw();

      return part;
    }

    const add = (after: TaggedPart): TaggedPart => {
      const { changes } = this.area;
      const added = { owner: this.heir, number: changes.nextNumber++, element: part.element };

      changes.added.push({ part: added, after });

      return added;
    };
    let first = part;

    if (at < 0) {
      // All of this object was in a part of what draws it. Now it has some itself
      first = add(part);

      const around: AreaMark = {
        ...{ isKept: true, isEmpty: this.isEmpty, isCut: true },
        ...{ number: first.number, added: first, isAround: true, isInText: false },
        ...{ start: 0, end: 0, properties: undefined },
        tag: part.element!.raw("S") ?? PdfName.of("Span"),
      };

      openMarks.unshift(around);
      marks.unshift(around);
    }

    const [divided, ...inside] = marks;

    marks.forEach(mark => (mark.isCut = true));
    this.closeMarks(marks.length);

    if (object) {
      inside.forEach(mark => this.openAgain(mark));
      object.draw();
      this.closeMarks(inside.length);
    }

    const second = add(object?.last ?? first);

    for (const mark of [{ ...divided, number: second.number, added: second }, ...inside]) {
      if (endsText && mark.isInText) {
        this.beginTextAgain(distance);
      }

      this.openAgain(mark);
    }

    if (endsText) {
      this.beginTextAgain(distance);
    }

    if (divided.isAround) {
      this.lastPart = second;
    }

    return first;
  }

  /** End the innermost marks, and before those that began outside of it, the text. */
  private closeMarks(count: number): void {
    for (let i = 0; i < count; i++) {
      if (this.isInText && !this.openMarks.at(-1)!.isInText) {
        this.out.raw("\n").op("ET");
        this.isInText = false;
      }

      this.finishMark();
    }
  }

  /** Begin a mark once more. One with a number has another one now, and no words: they were for all of it. */
  private openAgain({ number, properties, source, tag, ...mark }: AreaMark): void {
    const { out } = this;
    const start = out.length;
    let own = properties;

    if (source) {
      this.keep(source.operator, source.start, source.end, source.operands);
    } else {
      own = new PdfDict({ ...Object.fromEntries(withoutWords(properties)), MCID: number });
      out.raw("\n").value(tag).value(own).op("BDC");
    }

    this.openMarks.push({
      ...mark,
      ...{ number, properties: own, source, tag, isEmpty: true, isCut: true },
      ...{ start, end: out.length },
    });
  }

  /**
   * How far the text has gone on its line. Undefined if it cannot end here and go on: letters that cut off what
   * comes after them do that together, at the end of the text (9.4.1).
   */
  private get distanceInLine(): number | undefined {
    const { clip, line, text } = this;
    const { font, mode, scale, size } = this.state;
    const { e, f } = line.inverse ? text.andThen(line.inverse) : { e: NaN, f: NaN };
    const distance = font?.vertical ? f : e / scale;

    return mode < CLIPS && clip.isEmpty && !clip.isCut && size !== 0 && Number.isFinite(distance)
      ? distance
      : undefined;
  }

  /** Go on with a text that had to end, so that its lines are where they were. */
  private beginTextAgain(distance: number): void {
    const { a, b, c, d, e, f } = this.line;

    if (!this.isInText) {
      this.out.raw("\n").op("BT");
      [a, b, c, d, e, f].forEach(value => this.out.value(value));
      this.out.op("Tm");
      this.moveText(distance);
      this.isInText = true;
    }
  }

  private beginMark(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const { out } = this;
    const [tag, value] = operands;
    const from = out.length;

    const number = operator === "BDC" ? markOf(operands, resources) : undefined;

    this.keep(operator, start, end);
    this.openMarks.push({
      isKept: true,
      number,
      isEmpty: true,
      isCut: false,
      start: from,
      end: out.length,
      tag,
      properties: propertiesOf(value, resources),
      source: number === undefined ? { operator, operands, start, end } : undefined,
      isInText: this.isInText,
    });
  }

  /** Keep a point that has a mark (14.6.1), but no words of it. It has no size, so nobody knows what they are about. */
  private keepPoint(operands: PdfValue[], resources: PdfDict, start: number, end: number): void {
    const properties = propertiesOf(operands[1], resources);

    if (properties && WORDS.some(key => properties.has(key))) {
      this.area.changes.words.add(properties);
      this.out.raw("\n").value(operands[0]).op("MP");
    } else {
      this.keep("DP", start, end);
    }
  }

  private finishMark(source?: readonly [start: number, end: number]): void {
    const mark = this.closeMark(source);

    if (!mark?.isCut) {
      return;
    }

    const { number, properties, tag } = mark;
    const hasWords = nameOf(tag) === "AF" || WORDS.some(key => properties?.has(key));

    if (properties && hasWords) {
      this.area.changes.words.add(properties);
    }

    // Marks can be in each other, so this is written at the end, all at once
    const begin = (write: (out: ContentWriter) => ContentWriter) =>
      this.begins.push({
        start: mark.start,
        end: mark.end,
        bytes: write(new ContentWriter().raw("\n")).bytes,
      });

    if (number !== undefined && mark.isEmpty) {
      // Its element is gone. What sets the place of other texts can still be there, and must not be without a tag
      begin(out => out.value(PdfName.of("Artifact")).op("BMC"));

      return;
    }

    if (number !== undefined) {
      this.cutMarks.add(number);
    }

    if (mark.isAround && mark.end === 0) {
      begin(out =>
        out
          .value(tag)
          .value(new PdfDict({ MCID: number! }))
          .op("BDC"),
      );
    }

    // The words can say what is gone. Files can belong to a part of a page, too, such as the source of a formula
    if (hasWords) {
      begin(out =>
        out
          .value(tag)
          .value(new PdfDict(Object.fromEntries(withoutWords(properties))))
          .op("BDC"),
      );
    }
  }

  /** Look for patterns in the colors. Tells if there is one, which is written when it is used. */
  private setPattern(operator: string, operands: PdfValue[], resources: PdfDict): boolean {
    const use = COLORS[operator];

    if (operator === "q") {
      this.savedPatterns.push({ ...this.patterns });
    } else if (operator === "Q") {
      this.patterns = this.savedPatterns.pop() ?? this.patterns;
    } else if (use) {
      const tint = operands.slice(0, -1);
      const name = nameOf(operands.at(-1));
      const pattern =
        operator.toLowerCase() === "scn" ? resources.dict("Pattern")?.stream(name) : undefined;

      this.patterns[use] = pattern && { name, pattern, operator, tint };

      return pattern !== undefined;
    }

    return false;
  }

  /** Draw a path without what is in the area. */
  private paint(operator: string, resources: PdfDict, start: number, end: number): void {
    const { out } = this;
    const { matrix } = this.state;
    const { region } = this.area;
    const all = this.steps;
    const steps = all.filter(step => this.kindOf(step.operator) === "path");
    const clip = all.find(step => step.operator.startsWith("W"))?.operator;
    const isLine = operator === "S" || operator === "s";
    const uses = (["fill", "stroke"] as const).filter(use =>
      use === "fill" ? !isLine : !/f/i.test(operator),
    );
    const closed = CLOSING[operator];
    const left = cutPath(
      closed ? [...steps, { operator: "h", operands: [] }] : steps,
      matrix,
      region,
      clip || uses.length === 1 ? (isLine && !clip ? "line" : "area") : "both",
    );

    this.steps = [];

    if (operator !== "n") {
      this.usePatterns(uses, cornersAround(steps, matrix), resources);
    }

    if (!left) {
      all.forEach(step => this.keep(step.operator, step.start, step.end, step.operands));
      this.keep(operator, start, end, []);
      this.tellMark(operator !== "n", false);
    } else {
      const isDrawn = left.length > 0 && operator !== "n";

      this.readHere(this.newPlacesAt(cornersAround(steps, matrix), false), false);
      this.change(isDrawn);
      out.raw("\n");

      if (isDrawn) {
        out.raw(left).op(closed ?? operator);
      }

      if (clip) {
        // If nothing is left of it, nothing of what comes after it can be seen
        out.raw(left.length > 0 ? left : "0 0 0 0 re\n");
        out.op(clip).op("n");
      }
    }
  }

  /**
   * Set the patterns that are used now. They wait until then, because it depends on what is drawn with them how
   * much of them can stay.
   */
  private usePatterns(
    uses: ReadonlyArray<keyof Patterns>,
    shape: readonly Point[],
    resources: PdfDict,
  ): void {
    for (const use of uses) {
      const color = this.patterns[use];

      if (!color) {
        continue;
      }

      const cut = this.cutPattern(color, shape, resources);
      const name = cut ?? color.name;

      if (cut !== undefined) {
        this.change(true);
      }

      if (color.active !== name) {
        this.out.raw("\n");
        color.tint.forEach(value => this.out.value(value));
        this.out.value(PdfName.of(name)).op(color.operator);
        this.patterns[use] = { ...color, active: name };
      }
    }
  }

  /**
   * The name of a pattern without what is in the area. Nothing if it does not change, or if it is repeated so often
   * that the same can be seen elsewhere.
   */
  private cutPattern(
    { name, pattern }: PatternColor,
    shape: readonly Point[],
    resources: PdfDict,
  ): string | undefined {
    const { area, shared, level, cutPatterns } = this;
    const { dict } = pattern;
    const matrix = (Matrix.from(dict.numbers("Matrix")) ?? Matrix.identity).andThen(this.base);
    const toPattern = matrix.inverse;
    const box = boxFromArray(dict.numbers("BBox"));
    const [stepX, stepY] = ["XStep", "YStep"].map(key => Math.abs(dict.number(key) ?? 0));

    if (!toPattern || !box || !stepX || !stepY || shape.length === 0) {
      return undefined;
    }

    // The tiles that the shape has
    const { x, y, width, height } = boxAround(shape.map(point => toPattern.apply(point)));
    const [left, right] = [x - box.x - box.width, x + width - box.x].map(at => at / stepX);
    const [top, bottom] = [y - box.y - box.height, y + height - box.y].map(at => at / stepY);
    const columns = numbersBetween(left, right);
    const rows = numbersBetween(top, bottom);

    if (columns.length * rows.length > MAX_TILES) {
      return undefined;
    }

    const tiles = rows
      .flatMap(row => columns.map(column => [column * stepX, row * stepY] as const))
      .filter(([dx, dy]) => {
        const tile = Matrix.translate(dx, dy).andThen(matrix);

        return area.region.touches(cornersOf(box).map(corner => tile.apply(corner)));
      });
    const key = JSON.stringify([name, tiles]);

    if (tiles.length === 0 || cutPatterns.has(key)) {
      return cutPatterns.get(key);
    }

    const edited = this.lookInto(pattern, data => {
      let content = data;
      let own = resourcesOf(dict, resources);

      for (const [dx, dy] of tiles) {
        // What is drawn with it says where it is read
        const editor = new AreaEditor(
          { ...area, labels: undefined, resources: own },
          level + 1,
          shared,
        );
        const result = editor.apply(content, Matrix.translate(dx, dy).andThen(matrix), dict);

        if (result) {
          ({ content, resources: own } = result);
        }
      }

      return { content, own, isCut: content !== data };
    }) ?? { content: new Uint8Array(), own: new PdfDict(), isCut: true };

    let copyName: string | undefined;

    if (edited.isCut) {
      const { content, own } = edited;
      const copy = new PdfStream(dict.clone().set("Resources", own), content);

      copy.setData(content);

      const ref = area.context.objects.add(copy);

      area.changes.replaced.set(dict, ref);
      copyName = this.names.nameOf("Pattern", ref);
    }

    cutPatterns.set(key, copyName);

    return copyName;
  }

  /** Show a text without the glyphs that are in the area. All others stay where they are. */
  private cutText(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    const { glyphs, text, line, last, out } = this;
    const place = [resources, start, end] as const;

    glyphs.length = 0;
    super.run(operator, operands, ...place);
    this.usePatterns(["fill", "stroke"], cornersOfAll(glyphs), resources);

    // One after the other, because signs depend on what comes before them
    const areGone = glyphs.map(glyph => this.isGone(glyph));
    const isCut = areGone.includes(true);

    if (this.state.mode >= CLIPS) {
      this.clip.isCut ||= isCut;
      this.clip.isEmpty &&= glyphs.every(({ text }, i) => areGone[i] || isBlank(text));
    }

    if (!isCut) {
      this.keep(operator, start, end);
      this.tellMark(true, false);

      return;
    }

    // Once more, glyph by glyph
    Object.assign(this, { text, line, last });

    if (operator === '"') {
      out.raw("\n").raw(spacingOf(operands));
    }

    if (operator === '"' || operator === "'") {
      super.run("T*", [], ...place);
      out.raw("\n").op("T*");
    }

    const value = operands[operator === '"' ? 2 : 0];
    const left: Array<number | number[]> = [];

    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "number") {
        super.run("TJ", [[item]], ...place);
        left.push(item);
      } else if (item instanceof PdfString) {
        this.cutString(item.bytes, left, place);
      }
    }

    this.showLeft(left);
  }

  /** Show what is left of a text up to here, and forget it. */
  private showLeft(left: Array<number | number[]>): void {
    this.change(left.some(item => typeof item !== "number"));

    if (left.length > 0) {
      this.out.raw("\n").value(joinItems(left)).op("TJ");
      left.length = 0;
    }
  }

  private cutString(
    bytes: Uint8Array,
    left: Array<number | number[]>,
    place: readonly [PdfDict, number, number],
  ): void {
    const { glyphs } = this;
    const { font, size } = this.state;
    let at = 0;

    for (const { size: length } of font?.glyphs(bytes) ?? []) {
      const { distance } = this;
      const code = bytes.subarray(at, at + length);

      at += length;
      glyphs.length = 0;
      super.run("Tj", [new PdfString(code)], ...place);

      let places: Place[] = [];

      if (
        glyphs.length > 0 &&
        this.isGone(glyphs[0], core => (places = this.newPlacesAt(core, true)))
      ) {
        left.push(size === 0 ? 0 : ((distance - this.distance) * 1000) / size);

        if (places.length > 0) {
          this.showLeft(left);
          this.readHere(places, true);
        }
      } else {
        left.push([...code]);
      }
    }
  }

  /** @param tell Gets the shape of what is gone. Signs are gone together with their letter, and not told */
  private isGone(glyph: PlacedGlyph, tell?: (core: readonly Point[]) => void): boolean {
    const { x, y, dx, dy, alongX, alongY, upX, upY, font, text } = glyph;
    const { last } = this;
    const { region } = this.area;
    const size = sizeOf(glyph);
    const width = dx * alongX + dy * alongY;
    const hasWidth = Math.abs(width) > size * 1e-3;

    if (!hasWidth) {
      const isBehind = Math.hypot(x - last.x, y - last.y) < size * SIGN.away;

      if (isBehind && (last.isGone || isMark(text))) {
        return last.isGone;
      }
    }

    // Signs that come before their letter, and letters of fonts that do not know how wide they are
    const [from, to] = hasWidth
      ? [CORE.from * width, CORE.to * width]
      : [-SIGN.half * size, SIGN.half * size];
    const { low, high } = this.sideOf(glyph);
    const at = (along: number, up: number): Point => ({
      x: x + along * alongX + up * alongY,
      y: y + along * alongY - up * alongX,
    });
    const [bottom, top] = [low * size, high * size];
    const core = [at(from, bottom), at(to, bottom), at(to, top), at(from, top)];
    const isGone = region.touches(core);

    if (isGone) {
      tell?.(core);
    }

    if (hasWidth) {
      this.last = { x: x + dx, y: y + dy, isGone };
    }

    return isGone;
  }

  /** Where a letter is, as seen from its line. In font sizes */
  private sideOf({ font, alongX, alongY, upX, upY }: PlacedGlyph): { low: number; high: number } {
    const { bottom, top } = CORE;

    // The line is in the middle
    if (font.vertical) {
      return { low: -top / 2, high: top / 2 };
    }

    let way = this.shared.ways.get(font);

    if (!way) {
      way = font.dict.name("Subtype") === "Type3" ? wayOfDrawings(font.dict) : { isUp: true };
      this.shared.ways.set(font, way);
    }

    const isMirrored = upX * alongY - upY * alongX < 0;

    if (way.isUp !== isMirrored) {
      return { low: bottom, high: top };
    }

    // Better too much than a letter that stays
    return { low: -top, high: way.isGuess ? top : -bottom };
  }

  private drawAny(operands: PdfValue[], resources: PdfDict, start: number, end: number): void {
    const value = resources.dict("XObject")?.raw(nameOf(operands[0]));
    const object = deref(value);
    const type = object instanceof PdfStream ? object.dict.name("Subtype") : undefined;

    // A form begins with the colors that are set
    this.usePatterns(["fill", "stroke"], type === "Image" ? this.imageCorners : [], resources);

    if (!(object instanceof PdfStream) || (type !== "Form" && type !== "Image")) {
      this.keep("Do", start, end);

      return;
    }

    const { changes } = this.area;
    const count = changes.added.length;
    const form = type === "Form" ? this.cutForm(object, resources, true) : undefined;
    const result =
      type === "Image" ? this.cutImage(object, resources) : form === "same" ? form : form?.ref;

    if (result === "same") {
      this.keep("Do", start, end);
      this.tellMark(true, false);

      return;
    }

    changes.replaced.set(object.dict, result);

    const draw = () => {
      this.change(result !== undefined);

      if (result) {
        this.out
          .raw("\n")
          .value(PdfName.of(this.names.nameOf("XObject", result)))
          .op("Do");
      }
    };

    if (form !== undefined && form !== "same" && form.last) {
      this.divide({ draw, last: form.last });
    } else {
      // An image has no parts itself. Those that are new then are around it
      if (type === "Form" && !result) {
        this.forgetParts(count);
      }

      draw();
    }
  }

  /** Forget the new parts of an object that is gone. What was to be read behind them is read where it was. */
  private forgetParts(count: number): void {
    const { added, places } = this.area.changes;
    const gone = added.splice(count).reverse();
    const here = new Map<Place, { isText: boolean }>();

    for (const [place, known] of gone.length > 0 ? places : []) {
      const left = gone.reduce<TaggedPart>(
        (at, { part, after }) => (isSamePart(at, part) ? after : at),
        known,
      );

      if (left !== known && isSamePart(left, this.part)) {
        here.set(place, known);
      } else if (left !== known) {
        places.set(place, { ...left, isText: known.isText });
      }
    }

    const part = here.size > 0 ? this.divide() : undefined;

    here.forEach(({ isText }, place) => part && places.set(place, { ...part, isText }));
  }

  private inlineImage(
    image: PdfValue | undefined,
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    if (!(image instanceof PdfStream)) {
      return;
    }

    this.usePatterns(["fill"], this.imageCorners, resources);

    const result = this.cutImage(image, resources);

    if (result === "same") {
      this.keep("BI", start, end);
      this.tellMark(true, false);

      return;
    }

    this.change(result !== undefined);

    if (result) {
      this.out
        .raw("\n")
        .value(PdfName.of(this.names.nameOf("XObject", result)))
        .op("Do");
    }
  }

  /** Where an image goes that is drawn now */
  private get imageCorners(): Point[] {
    const { matrix } = this.state;

    return cornersOf({ x: 0, y: 0, width: 1, height: 1 }).map(corner => matrix.apply(corner));
  }

  /** An image without what is in the area, or nothing if all of it is in there. */
  private cutImage(image: PdfStream, resources: PdfDict): PdfRef | "same" | undefined {
    const { region, context } = this.area;
    const { matrix } = this.state;
    const corners = this.imageCorners;

    if (!region.touches(corners)) {
      return "same";
    }

    this.readHere(this.newPlacesAt(corners, false), false);

    if (region.contains(corners)) {
      return undefined;
    }

    let cut: PdfStream;

    try {
      cut = blankImage(image, {
        resources,
        rows: region.rowsOf(matrix),
        add: mask => context.objects.add(mask),
        warn: problem =>
          context.warn(problem, [problem.message], ". Kradat keeps the rest of the image"),
      });
    } catch (error) {
      if (!(error instanceof PdfError)) {
        throw error;
      }

      // Files of pictures can have more pixels with `maxPixels`, but there is no such option here
      const problem =
        error.code === "too-large"
          ? new PdfError("too-large", "An image is too large to remove only a part of it", {
              cause: error,
            })
          : error;

      // Nothing of what is in the area can stay
      context.report(problem, [problem.message], ". Kradat removes the whole image");

      return undefined;
    }

    const space = cut.dict.name("ColorSpace");

    cut.dict
      .set("Type", PdfName.of("XObject"))
      .set("Subtype", PdfName.of("Image"))
      // An image inside of the content can use the names of the page
      .set(
        "ColorSpace",
        resources.dict("ColorSpace")?.raw(space ?? "") ?? cut.dict.raw("ColorSpace"),
      );

    return context.objects.add(cut);
  }

  /**
   * A form without what is in the area. It is a new one, because it can be somewhere else, too. Nothing if it is empty
   * then and can go.
   */
  private cutForm(
    form: PdfStream,
    resources: PdfDict,
    canGo = false,
  ): { ref: PdfRef; last?: TaggedPart } | "same" | undefined {
    const { area, shared, level } = this;
    const { dict } = form;
    const copy = new PdfStream(dict.clone(), new Uint8Array(0));
    const matrix = (Matrix.from(dict.numbers("Matrix")) ?? Matrix.identity).andThen(
      this.state.matrix,
    );
    const box = boxFromArray(dict.numbers("BBox"));

    // Nobody sees what is outside of the box, but it can be copied. So this is only for what cannot be read
    const isAway =
      box !== undefined && !area.region.touches(cornersOf(box).map(corner => matrix.apply(corner)));
    const edit = (data: Uint8Array): AreaContent | "same" | "empty" => {
      const editor = new AreaEditor(
        {
          ...area,
          part: this.part,
          resources: resourcesOf(dict, resources),
          // What a soft mask is for says where it is read
          labels: canGo ? area.labels : undefined,
        },
        level + 1,
        shared,
      );

      editor.state = { ...this.state };

      const left = editor.apply(data, matrix, dict, copy.dict);

      return !left ? "same" : editor.isEmpty && canGo ? "empty" : left;
    };
    const left = this.lookInto(form, edit, isAway) ?? (isAway ? "same" : undefined);

    if (!left || left === "same" || left === "empty") {
      return left === "same" ? left : undefined;
    }

    copy.dict.set("Resources", left.resources);
    copy.setData(left.content);

    for (const key of [...COPIES, "StructParents", "StructParent"]) {
      copy.dict.delete(key);
    }

    const ref = area.context.objects.add(copy);

    area.changes.copies.set(copy.dict, ref);

    return { ref, last: left.last };
  }

  /** Edit what a form or a pattern draws. Nothing if no viewer can show it, or if it is too much. */
  private lookInto<T>(
    stream: PdfStream,
    edit: (content: Uint8Array) => T,
    isAway = false,
  ): T | undefined {
    const { area, shared, level } = this;

    // Damaged files have forms that contain themselves
    if (level >= MAX_DEPTH || shared.open.has(stream.dict)) {
      return undefined;
    }

    const { data } = shared.bytes > MAX_FORM_BYTES ? stream : decodeStream(stream);

    shared.bytes += Math.max(data.length, MIN_FORM_BYTES);

    if (shared.bytes > MAX_FORM_BYTES) {
      if (!isAway && !shared.isTold) {
        const message = "The page draws the same things too often";

        shared.isTold = true;
        area.context.report(
          new PdfError("too-large", message),
          [message],
          ". Kradat removes some of them",
        );
      }

      return undefined;
    }

    shared.open.add(stream.dict);

    const result = edit(data);

    shared.open.delete(stream.dict);

    return result;
  }

  /** Use a graphics state. Its soft mask is a drawing too, and its shape can say what was there. */
  private useState(operands: PdfValue[], resources: PdfDict, start: number, end: number): void {
    const state = resources.dict("ExtGState")?.dict(nameOf(operands[0]));
    const mask = state?.dict("SMask");
    const form = mask?.stream("G");
    // Also if it is empty then: that hides everything, and no mask hides nothing
    const result = form ? this.cutForm(form, resources) : "same";

    if (!state || !mask || !form || result === "same") {
      this.keep("gs", start, end);

      return;
    }

    const { context, changes } = this.area;
    const left = state
      .clone()
      .set("SMask", result ? mask.clone().set("G", result.ref) : PdfName.of("None"));

    this.isChanged = true;
    changes.replaced.set(form.dict, result?.ref);
    this.out
      .raw("\n")
      .value(PdfName.of(this.names.nameOf("ExtGState", context.objects.add(left))))
      .op("gs");
  }
}

/** The properties of a mark, which can have a name in the resources (14.6.2) */
const propertiesOf = (value: PdfValue | undefined, resources: PdfDict): PdfDict | undefined =>
  toDict(value instanceof PdfName ? resources.dict("Properties")?.get(value.text) : value);

/** What else a mark says, which can be written in the content. Files can belong to it too, by reference */
const withoutWords = (properties: PdfDict | undefined): Array<[string, PdfValue]> =>
  (properties?.entries() ?? []).filter(
    ([key, value]) => !WORDS.includes(key) && !(value instanceof PdfRef),
  );

const isSamePart = (a: TaggedPart, b: TaggedPart | undefined): boolean =>
  a.owner === b?.owner && a.number === b.number;

/** Put bytes and moves together that follow each other. */
function joinItems(items: ReadonlyArray<number | number[]>): PdfArray {
  const joined: Array<number | number[]> = [];

  for (const item of items) {
    const last = joined.at(-1);

    if (typeof item === "number" && typeof last === "number") {
      joined[joined.length - 1] = last + item;
    } else if (typeof item !== "number" && last !== undefined && typeof last !== "number") {
      last.push(...item);
    } else {
      joined.push(typeof item === "number" ? item : [...item]);
    }
  }

  return joined.map(item =>
    // More digits than this make no difference
    typeof item === "number"
      ? Math.round(item * 1000) / 1000
      : new PdfString(Uint8Array.from(item)),
  );
}

const cornersOf = ({ x, y, width, height }: Box): Point[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];

/** The corners of a box around glyphs. */
function cornersOfAll(glyphs: readonly PlacedGlyph[]): Point[] {
  const points = glyphs.flatMap(({ x, y, dx, dy, upX, upY }) => [
    { x, y },
    { x: x + dx + upX, y: y + dy + upY },
  ]);

  return points.length > 0 ? cornersOf(boxAround(points)) : [];
}

/** All whole numbers between two others. Nothing begins right at the end of something else */
function numbersBetween(low: number, high: number): number[] {
  const first = Math.floor(low + 1e-3) + 1;
  const count = Math.ceil(high - 1e-3) - first;

  // More are not needed
  return Array.from({ length: Math.min(Math.max(count, 0), MAX_TILES + 1) }, (_, i) => first + i);
}

/** The corners of a box around a path. */
function cornersAround(steps: readonly PathStep[], matrix: Matrix): Point[] {
  const points = steps.flatMap(({ operator, operands }) => {
    const numbers = operands.filter(operand => typeof operand === "number");

    if (operator === "re" && numbers.length === 4) {
      const [x, y, width, height] = numbers;

      return cornersOf({ x, y, width, height });
    }

    return Array.from({ length: numbers.length >> 1 }, (_, i) => ({
      x: numbers[i * 2],
      y: numbers[i * 2 + 1],
    }));
  });

  return points.length > 0 ? cornersOf(boxAround(points)).map(corner => matrix.apply(corner)) : [];
}

const PERCENT = 0x25;

/** How many bytes come before the first thing that is not a comment (7.2.4) */
function lengthOfComments(source: Uint8Array): number {
  let at = 0;

  while (at < source.length && (source[at] === PERCENT || source[at] <= 0x20)) {
    if (source[at] === PERCENT) {
      while (at < source.length && source[at] !== 0x0a && source[at] !== 0x0d) {
        at++;
      }
    } else {
      at++;
    }
  }

  return at;
}
