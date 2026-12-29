/** Writes the CMap that tells viewers the text of the glyphs (ISO 32000-1, 9.10.3). */

/** Lists can have no more entries than this */
const MAX_ENTRIES = 100;

const hex = (code: number, size = 2): string =>
  code
    .toString(16)
    .toUpperCase()
    .padStart(size * 2, "0");

const utf16 = (text: string): string =>
  Array.from({ length: text.length }, (_, i) => hex(text.charCodeAt(i))).join("");

/**
 * @param texts The texts by code
 * @param size How many bytes a code has
 */
export function writeToUnicode(
  texts: Iterable<[code: number, text: string]>,
  size: 1 | 2 = 2,
): string {
  const ranges: Array<{ first: number; last: number; text: string }> = [];

  for (const [code, text] of [...texts].sort(([a], [b]) => a - b)) {
    const range = ranges.at(-1);
    const by = code - (range?.first ?? 0);

    // Codes that follow each other, for characters that do too. Only the last byte may change
    if (
      range &&
      code === range.last + 1 &&
      text.length === 1 &&
      range.text.length === 1 &&
      text.charCodeAt(0) === range.text.charCodeAt(0) + by &&
      code >> 8 === range.first >> 8 &&
      text.charCodeAt(0) >> 8 === range.text.charCodeAt(0) >> 8
    ) {
      range.last = code;
    } else {
      ranges.push({ first: code, last: code, text });
    }
  }

  const lines = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    `<${hex(0, size)}> <${"FF".repeat(size)}>`,
    "endcodespacerange",
  ];

  const single = ranges.filter(({ first, last }) => first === last);
  const longer = ranges.filter(({ first, last }) => first !== last);

  for (let i = 0; i < single.length; i += MAX_ENTRIES) {
    const part = single.slice(i, i + MAX_ENTRIES);

    lines.push(`${part.length} beginbfchar`);
    lines.push(...part.map(({ first, text }) => `<${hex(first, size)}> <${utf16(text)}>`));
    lines.push("endbfchar");
  }

  for (let i = 0; i < longer.length; i += MAX_ENTRIES) {
    const part = longer.slice(i, i + MAX_ENTRIES);

    lines.push(`${part.length} beginbfrange`);
    lines.push(
      ...part.map(
        ({ first, last, text }) => `<${hex(first, size)}> <${hex(last, size)}> <${utf16(text)}>`,
      ),
    );
    lines.push("endbfrange");
  }

  lines.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");

  return lines.join("\n");
}
