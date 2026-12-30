/** What the looks of a font are called. */

import { ByteBuffer } from "../../syntax/bytes";
import { type Binary, u16 } from "../binary";
import type { TrueTypeFont } from "../truetype";
import type { FontAxis } from "./variations";

/** Kinds of names: https://learn.microsoft.com/typography/opentype/spec/name#name-ids */
const FAMILY = 1;
const POST_SCRIPT = 6;
/** The family with all of its looks, and not only regular, bold and italic */
const WHOLE_FAMILY = 16;
/** What the names of looks begin with */
const PREFIX = 25;

const plain = (name: string): string => name.replace(/[^A-Za-z0-9]/g, "");

/**
 * The name that programs know this look by, such as "Inter-Bold"
 * (Adobe Technical Note 5902, "PostScript Name Generation for Variation Fonts").
 */
export function nameAt(
  font: TrueTypeFont,
  axes: readonly FontAxis[],
  values: readonly number[],
): string {
  const fvar = font.table("fvar");
  const size = fvar.u16(14);
  const start = fvar.u16(4) + fvar.u16(8) * fvar.u16(10);
  const hasNames = size >= 6 + axes.length * 4;
  const family = plain(
    font.nameEntry(PREFIX) ??
      font.nameEntry(WHOLE_FAMILY) ??
      font.nameEntry(FAMILY) ??
      font.name.split("-")[0],
  );

  for (let i = 0; i < fvar.u16(12) && size; i++) {
    const at = start + i * size;

    if (values.every((value, axis) => Math.abs(fvar.fixed(at + 4 + axis * 4) - value) < 1e-4)) {
      const name = hasNames ? font.nameEntry(fvar.u16(at + 4 + axes.length * 4)) : undefined;
      const style = plain(font.nameEntry(fvar.u16(at)) ?? "");

      if (name || style) {
        return name || `${family}-${style}`;
      }
    }
  }

  const changes = axes.map(({ tag, default: usual }, i) =>
    values[i] === usual ? "" : `_${Number(values[i].toFixed(3))}${tag.trim()}`,
  );

  return family + changes.join("");
}

/** The table "name" with another PostScript name, which is the one that PDF files have. */
export function rename(table: Binary, name: string): Uint8Array {
  const strings = table.u16(4);
  const texts = new ByteBuffer();
  const records: number[][] = [];
  /** @param keys Platform, encoding, language, and kind of name */
  const add = (keys: Iterable<number>, text: Uint8Array) => {
    // There is no room for more in the table. The new name is the first one
    if (texts.length <= 0xffff) {
      records.push([...keys, ...u16(text.length), ...u16(texts.length)]);
      texts.append(text);
    }
  };

  add(
    [3, 1, 0x409, POST_SCRIPT].flatMap(u16),
    Uint8Array.from(Array.from(name, char => u16(char.charCodeAt(0))).flat()),
  );

  for (let i = 0; i < table.u16(2); i++) {
    const record = table.part(6 + i * 12, 12);

    // Languages above that are in a list which only some tables have
    if (record.length === 12 && record.u16(6) !== POST_SCRIPT && record.u16(4) < 0x8000) {
      add(record.bytes.subarray(0, 8), table.part(strings + record.u16(10), record.u16(8)).bytes);
    }
  }

  // In the order of their keys, because programs search for them
  records.sort((a, b) => {
    const at = a.findIndex((byte, i) => byte !== b[i]);

    return a[at] - b[at];
  });

  const out = new ByteBuffer();

  out.append(Uint8Array.from([0, records.length, 6 + records.length * 12].flatMap(u16)));
  out.append(Uint8Array.from(records.flat()));
  out.append(texts.finish());

  return out.finish();
}
