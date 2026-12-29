/** Writes CFF fonts that contain only some glyphs. */

import { ByteBuffer } from "../syntax/bytes";
import { u16, u32 } from "./binary";
import { type CffDict, type CffOutlines, DictOp } from "./cff";
import { cffStrings } from "./cff-strings";

/** A number in a dictionary, always with five bytes, so that offsets do not change the size */
const integer = (value: number): number[] => [29, ...u32(value)];

const operator = (op: number): number[] => (op >= 0x0c00 ? [12, op & 0xff] : [op]);

const entry = (op: number, ...values: number[]): number[] => [
  ...values.flatMap(integer),
  ...operator(op),
];

const copyOf = (dict: CffDict, op: number): number[] => [...(dict.get(op)?.raw ?? [])];

function writeIndex(items: readonly Uint8Array[]): Uint8Array {
  if (items.length === 0) {
    return Uint8Array.of(0, 0);
  }

  const total = items.reduce((sum, item) => sum + item.length, 1);
  const size = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4;
  const out = new ByteBuffer(3 + (items.length + 1) * size + total);
  const offset = (value: number) => out.append(Uint8Array.from(u32(value).slice(4 - size)));
  let end = 1;

  out.append(Uint8Array.of(...u16(items.length), size));
  offset(end);

  for (const item of items) {
    end += item.length;
    offset(end);
  }

  for (const item of items) {
    out.append(item);
  }

  return out.finish();
}

const text = (value: string): Uint8Array => Uint8Array.from(value, char => char.charCodeAt(0));

/**
 * The new font has numbers (CIDs) instead of glyph names, and they are the same as the
 * numbers of the glyphs. This is what composite fonts in PDF files expect.
 *
 * @param glyphs The glyphs the new font has, in their order there. The first one must be 0.
 * The same glyph can come more than once
 */
export function subsetCff(font: CffOutlines, glyphs: readonly number[]): Uint8Array {
  const used = [...new Set(glyphs.map(glyph => font.groupOf(glyph)))];
  const ownStrings = cffStrings().length;
  const name = font.name || "Font";
  const strings = writeIndex(["Adobe", "Identity", name].map(text));
  const outlines = writeIndex(glyphs.map(glyph => font.outline(glyph).data));

  // Format 2 with one range: 1, 2, 3 and so on
  const charset = Uint8Array.from(
    glyphs.length > 1 ? [2, ...u16(1), ...u16(glyphs.length - 2)] : [0],
  );
  const select = Uint8Array.from(
    writeSelect(glyphs.map(glyph => used.indexOf(font.groupOf(glyph)))),
  );

  // The outlines have no subroutines any more
  const hints = used.map(group =>
    Uint8Array.from(
      [...font.groups[group].hints].flatMap(([op, { raw }]) =>
        op === DictOp.Subrs || op === DictOp.VariationIndex ? [] : [...raw],
      ),
    ),
  );

  const header = Uint8Array.of(1, 0, 4, 4);
  const names = writeIndex([text(name)]);
  const noSubrs = writeIndex([]);
  const writeTop = (offsets: {
    charset: number;
    select: number;
    outlines: number;
    fonts: number;
  }) =>
    writeIndex([
      Uint8Array.from([
        // It has to come first
        ...entry(DictOp.RegistryOrdering, ownStrings, ownStrings + 1, 0),
        ...copyOf(font.top, DictOp.FontMatrix),
        ...copyOf(font.top, DictOp.FontBBox),
        ...entry(DictOp.CidCount, glyphs.length),
        ...entry(DictOp.Charset, offsets.charset),
        ...entry(DictOp.FontSelect, offsets.select),
        ...entry(DictOp.CharStrings, offsets.outlines),
        ...entry(DictOp.FontArray, offsets.fonts),
      ]),
    ]);
  const writeFonts = (hintsAt: number) => {
    let at = hintsAt;

    return writeIndex(
      used.map((group, i) => {
        const dict = Uint8Array.from([
          ...entry(DictOp.FontName, ownStrings + 2),
          ...copyOf(font.groups[group].dict, DictOp.FontMatrix),
          ...entry(DictOp.Private, hints[i].length, at),
        ]);

        at += hints[i].length;

        return dict;
      }),
    );
  };

  const topSize = writeTop({ charset: 0, select: 0, outlines: 0, fonts: 0 }).length;
  const charsetAt = header.length + names.length + topSize + strings.length + noSubrs.length;
  const selectAt = charsetAt + charset.length;
  const outlinesAt = selectAt + select.length;
  const fontsAt = outlinesAt + outlines.length;
  const hintsAt = fontsAt + writeFonts(0).length;
  const out = new ByteBuffer(hintsAt + 1024);

  for (const part of [
    header,
    names,
    writeTop({ charset: charsetAt, select: selectAt, outlines: outlinesAt, fonts: fontsAt }),
    strings,
    noSubrs,
    charset,
    select,
    outlines,
    writeFonts(hintsAt),
    ...hints,
  ]) {
    out.append(part);
  }

  return out.finish();
}

/** Format 3: ranges of glyphs with the same group */
function writeSelect(groups: readonly number[]): number[] {
  const ranges: number[][] = [];

  for (const [glyph, group] of groups.entries()) {
    if (glyph === 0 || group !== groups[glyph - 1]) {
      ranges.push([...u16(glyph), group]);
    }
  }

  return [3, ...u16(ranges.length), ...ranges.flat(), ...u16(groups.length)];
}
