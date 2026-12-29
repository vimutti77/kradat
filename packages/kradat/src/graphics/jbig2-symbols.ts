/** Texts in JBIG2 pictures: small pictures of letters, and where these are (ITU-T T.88, 6.4 and 6.5). */

import { ArithmeticDecoder } from "./arithmetic";
import { BitReader, type HuffmanTable, standardTable } from "./jbig2-codes";
import {
  Bitmap,
  bitsFor,
  damaged,
  decodeFaxBitmap,
  decodeGeneric,
  decodeRefinement,
  type GenericOptions,
  type Operator,
  type PixelBudget,
  type RefinementOptions,
  unpack,
} from "./jbig2-regions";

/** Letters are counted as if they had so many more pixels in each direction */
const LETTER = 8;

/** Undefined for the mark that ends a list */
type ReadNumber = () => number | undefined;

/** What pictures of letters tell, each with its own contexts or codes */
export interface TextNumbers {
  /** From one line to the next, and from its start to the start of the next one */
  lineStep: ReadNumber;
  firstStep: ReadNumber;
  /** From one letter to the next */
  step: ReadNumber;
  /** Where a letter is in its line */
  shift: ReadNumber;
  symbol: () => number;
  isRefined: () => number;
  refinedWidth: ReadNumber;
  refinedHeight: ReadNumber;
  refinedX: ReadNumber;
  refinedY: ReadNumber;
  /** Decode the changes of a letter, with what the format has around them */
  refine: (decode: (decoder: ArithmeticDecoder) => void) => void;
}

/** A number that has to be there */
function need(read: ReadNumber): number {
  const value = read();

  if (value === undefined) {
    throw damaged("a number is missing");
  }

  return value;
}

const integer = (decoder: ArithmeticDecoder): ReadNumber => {
  const contexts = new Uint8Array(512);

  return () => decoder.number(contexts);
};

/** @param symbolSize How many bits the number of a letter has */
export function arithmeticNumbers(decoder: ArithmeticDecoder, symbolSize: number): TextNumbers {
  const symbolContexts = new Uint8Array(2 ** symbolSize);
  const isRefined = integer(decoder);

  return {
    lineStep: integer(decoder),
    firstStep: integer(decoder),
    step: integer(decoder),
    shift: integer(decoder),
    symbol: () => decoder.fixed(symbolContexts, symbolSize),
    isRefined: () => need(isRefined),
    refinedWidth: integer(decoder),
    refinedHeight: integer(decoder),
    refinedX: integer(decoder),
    refinedY: integer(decoder),
    refine: decode => decode(decoder),
  };
}

export interface TextTables {
  firstStep: HuffmanTable;
  step: HuffmanTable;
  lineStep: HuffmanTable;
  refinedWidth: HuffmanTable;
  refinedHeight: HuffmanTable;
  refinedX: HuffmanTable;
  refinedY: HuffmanTable;
  refinedSize: HuffmanTable;
}

/** @param shiftSize How many bits tell where a letter is in its line */
export function huffmanNumbers(
  bits: BitReader,
  tables: TextTables,
  symbol: () => number,
  shiftSize: number,
): TextNumbers {
  const read = (table: HuffmanTable) => () => table.read(bits);

  return {
    lineStep: read(tables.lineStep),
    firstStep: read(tables.firstStep),
    step: read(tables.step),
    shift: () => bits.bits(shiftSize),
    symbol,
    isRefined: () => bits.bit(),
    refinedWidth: read(tables.refinedWidth),
    refinedHeight: read(tables.refinedHeight),
    refinedX: read(tables.refinedX),
    refinedY: read(tables.refinedY),
    refine(decode) {
      const size = need(read(tables.refinedSize));
      const start = bits.align();

      decode(new ArithmeticDecoder(bits.data, start, Math.min(start + size, bits.data.length)));
      bits.at = (start + size) * 8;
    },
  };
}

export interface TextOptions {
  /** How many letters there are */
  count: number;
  /** How many places a line has across */
  strip: number;
  symbols: readonly Bitmap[];
  operator: Operator;
  /** Lines go down, and not to the right */
  isTurned: boolean;
  /** Which corner of a letter is at its place: 0 bottom left, 1 top left, 2 bottom right, 3 top right */
  corner: number;
  /** Is added to each step between two letters */
  gap: number;
  /** Letters can be changed a little */
  refinement?: RefinementOptions & { contexts: Uint8Array };
}

/** Draw letters (6.4). */
export function drawText(
  bitmap: Bitmap,
  numbers: TextNumbers,
  options: TextOptions,
  budget: PixelBudget,
): void {
  const { count, strip, operator, isTurned, corner, gap } = options;
  const [isRight, isBottom] = [corner >= 2, corner % 2 === 0];
  // The side of a letter that is at the end of its step, and not at the start
  const isAtEnd = isTurned ? isBottom : isRight;
  let line = -need(numbers.lineStep) * strip;
  let first = 0;

  for (let done = 0; done < count;) {
    line += need(numbers.lineStep) * strip;
    first += need(numbers.firstStep);

    let along = first;

    for (;;) {
      const across = line + (strip === 1 ? 0 : need(numbers.shift));
      const symbol = readSymbol(numbers, options, budget);
      const { width, height } = symbol;
      const size = (isTurned ? height : width) - 1;

      along += isAtEnd ? size : 0;

      const [x, y] = isTurned ? [across, along] : [along, across];

      // Letters without pixels take time as well
      budget.take(width + LETTER, height + LETTER);
      bitmap.draw(symbol, isRight ? x - width + 1 : x, isBottom ? y - height + 1 : y, operator);
      along += isAtEnd ? 0 : size;
      done++;

      const step = numbers.step();

      if (step === undefined) {
        break;
      }

      if (done >= count) {
        // More letters than there should be: the rest is not for this text
        return;
      }

      along += step + gap;
    }
  }
}

function readSymbol(
  numbers: TextNumbers,
  { symbols, refinement }: TextOptions,
  budget: PixelBudget,
): Bitmap {
  const symbol = symbols[numbers.symbol()];

  if (!symbol) {
    throw damaged("a letter is missing");
  }

  if (!refinement || !numbers.isRefined()) {
    return symbol;
  }

  const [width, height] = [need(numbers.refinedWidth), need(numbers.refinedHeight)];
  const [x, y] = [need(numbers.refinedX), need(numbers.refinedY)];

  return refineSymbol(numbers, symbol, refinement, budget, {
    width: symbol.width + width,
    height: symbol.height + height,
    x: (width >> 1) + x,
    y: (height >> 1) + y,
  });
}

function refineSymbol(
  numbers: TextNumbers,
  symbol: Bitmap,
  refinement: RefinementOptions & { contexts: Uint8Array },
  budget: PixelBudget,
  { width, height, x, y }: { width: number; height: number; x: number; y: number },
): Bitmap {
  const refined = bitmapOf(width, height, budget);

  numbers.refine(decoder =>
    decodeRefinement(decoder, refinement.contexts, refined, symbol, [x, y], refinement),
  );

  return refined;
}

/** A new picture, with a size that the file has calculated */
export function bitmapOf(width: number, height: number, budget: PixelBudget): Bitmap {
  if (width < 0 || height < 0) {
    throw damaged("a letter has no size");
  }

  return new Bitmap(width, height, budget);
}

export interface SymbolTables {
  height: HuffmanTable;
  width: HuffmanTable;
  size: HuffmanTable;
  count: HuffmanTable;
}

export interface SymbolOptions {
  /** Pictures of other dictionaries, which can be used and given on */
  known: readonly Bitmap[];
  newCount: number;
  exportCount: number;
  /** If codes have different lengths. Otherwise it is all arithmetic */
  tables?: SymbolTables;
  generic: GenericOptions & { contexts: Uint8Array };
  /** Letters are made of others */
  refinement?: RefinementOptions & { contexts: Uint8Array };
}

/** Read the pictures of letters (6.5). */
export function readSymbols(
  data: Uint8Array,
  options: SymbolOptions,
  budget: PixelBudget,
): Bitmap[] {
  const { known, newCount, exportCount, tables, generic, refinement } = options;
  const symbols = [...known];
  const total = known.length + newCount;

  budget.take(newCount * LETTER, LETTER);

  const bits = new BitReader(data);
  const decoder = new ArithmeticDecoder(data);
  const read = (table: HuffmanTable | undefined): ReadNumber =>
    table ? () => table.read(bits) : integer(decoder);
  const [heights, widths, counts] = [tables?.height, tables?.width, tables?.count].map(read);
  // With codes, a number has one bit at least
  const symbolSize = Math.max(bitsFor(total), tables ? 1 : 0);
  const numbers = tables
    ? huffmanNumbers(bits, SMALL_TEXT, () => bits.bits(symbolSize), 0)
    : arithmeticNumbers(decoder, symbolSize);
  let height = 0;

  while (symbols.length < total) {
    budget.take(LETTER, LETTER);
    height += need(heights);

    let width = 0;
    const row: number[] = [];

    for (;;) {
      const step = widths();

      if (step === undefined) {
        break;
      }

      if (symbols.length + row.length >= total) {
        throw damaged("it has too many letters");
      }

      width += step;

      if (tables && !refinement) {
        // All letters of a height come as one picture
        row.push(width);
      } else if (!refinement) {
        const symbol = bitmapOf(width, height, budget);

        decodeGeneric(decoder, generic.contexts, symbol, generic);
        symbols.push(symbol);
      } else {
        symbols.push(
          composeSymbol({
            width,
            height,
            count: need(counts),
            numbers,
            symbols,
            refinement,
            budget,
          }),
        );
      }
    }

    if (tables && !refinement) {
      readRow(bits, need(read(tables.size)), row, height, symbols, budget);
    }
  }

  return exported(symbols, exportCount, read(tables && standardTable(1)));
}

/** The tables for letters that are made of others (table 17) */
const SMALL_TEXT: TextTables = {
  get firstStep() {
    return standardTable(6);
  },
  get step() {
    return standardTable(8);
  },
  get lineStep() {
    return standardTable(11);
  },
  get refinedWidth() {
    return standardTable(15);
  },
  get refinedHeight() {
    return standardTable(15);
  },
  get refinedX() {
    return standardTable(15);
  },
  get refinedY() {
    return standardTable(15);
  },
  get refinedSize() {
    return standardTable(1);
  },
};

/** A letter that is another one with changes, or a small text of others (6.5.8.2). */
function composeSymbol(source: {
  width: number;
  height: number;
  count: number;
  numbers: TextNumbers;
  symbols: readonly Bitmap[];
  refinement: RefinementOptions & { contexts: Uint8Array };
  budget: PixelBudget;
}): Bitmap {
  const { width, height, count, numbers, symbols, refinement, budget } = source;

  if (count === 1) {
    const symbol = symbols[numbers.symbol()];
    const [x, y] = [need(numbers.refinedX), need(numbers.refinedY)];

    if (!symbol) {
      throw damaged("a letter is missing");
    }

    return refineSymbol(numbers, symbol, refinement, budget, { width, height, x, y });
  }

  const bitmap = bitmapOf(width, height, budget);

  drawText(
    bitmap,
    numbers,
    {
      ...{ count, symbols, refinement },
      ...{ strip: 1, operator: 0, isTurned: false, corner: 1, gap: 0 },
    },
    budget,
  );

  return bitmap;
}

/** Letters of the same height, which are next to each other in one picture (6.5.9). */
function readRow(
  bits: BitReader,
  size: number,
  widths: readonly number[],
  height: number,
  symbols: Bitmap[],
  budget: PixelBudget,
): void {
  const all = bitmapOf(
    widths.reduce((sum, width) => sum + width, 0),
    height,
    budget,
  );
  const start = bits.align();
  const length = size || ((all.width + 7) >> 3) * height;
  const data = bits.data.subarray(start, start + length);
  let left = 0;

  if (size) {
    decodeFaxBitmap(data, all);
  } else {
    unpack(data, all);
  }

  bits.at = (start + length) * 8;

  for (const width of widths) {
    if (width < 0) {
      throw damaged("a letter has no size");
    }

    symbols.push(all.crop(left, 0, width, height, budget));
    left += width;
  }
}

/** The pictures that others can use: runs of those that they cannot, and those that they can (6.5.10). */
function exported(symbols: readonly Bitmap[], count: number, read: ReadNumber): Bitmap[] {
  let all: Bitmap[] = [];
  let isExported = false;

  for (let at = 0, empty = 0; at < symbols.length && empty < 5;) {
    const run = need(read);

    if (run < 0) {
      throw damaged("it has a list with a wrong length");
    }

    if (isExported) {
      all = all.concat(symbols.slice(at, at + run));
    }

    at += run;
    empty = run === 0 ? empty + 1 : 0;
    isExported = !isExported;
  }

  return all.slice(0, count);
}
