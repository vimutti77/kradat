/**
 * Decodes the black and white pictures of scanners in the JBIG2 format (ITU-T T.88). It has each
 * letter only once, and says where on the page it is.
 */

import { PdfError } from "../syntax/errors";
import { ArithmeticDecoder } from "./arithmetic";
import { rowSize } from "./compress-pixels";
import {
  BitReader,
  type HuffmanTable,
  readSymbolCodes,
  readTable,
  standardTable,
} from "./jbig2-codes";
import {
  Bitmap,
  bitsFor,
  damaged,
  decodeFaxBitmap,
  decodeGeneric,
  decodeGrays,
  decodeRefinement,
  type GenericOptions,
  type Neighbor,
  neighborCount,
  type Operator,
  PixelBudget,
  pixelContexts,
  type RefinementOptions,
} from "./jbig2-regions";
import { arithmeticNumbers, drawText, huffmanNumbers, readSymbols } from "./jbig2-symbols";

/** A part of the picture, or something that others need */
interface Segment {
  number: number;
  type: number;
  refersTo: number[];
  data: Uint8Array;
  /** Whether the file ends before the data does */
  isCut: boolean;
}

/** A picture, or what is left of it */
interface DecodedJbig2 {
  /** One bit for each, where 0 is black, as in other pictures of PDF files */
  pixels: Uint8Array;
  /** What is wrong with the part that is missing */
  problem?: PdfError;
}

/** The letters that a segment has, and what it knows about pixels for the ones that come after it */
interface Dictionary {
  symbols: Bitmap[];
  contexts?: PixelKnowledge;
}

interface PixelKnowledge {
  generic: Uint8Array;
  refinement: Uint8Array;
}

/** Files have this in front, but not what is in a PDF file. Some programs forget to take it away */
const SIGNATURE = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a];
const UNKNOWN = 0xffffffff;
/** How long the part is that all regions begin with */
const REGION_HEADER = 17;

const END_OF_PAGE = 49;
const END_OF_FILE = 51;

/**
 * Decodes a picture. If a part of it is damaged, that is what the others have drawn.
 *
 * @param streams What several pictures share, and the picture itself
 * @param isAllowed Whether the caller has said that it can be so large
 */
export function decodeJbig2(
  streams: readonly Uint8Array[],
  width: number,
  height: number,
  isAllowed?: boolean,
): DecodedJbig2 {
  const picture = new Picture(width, height, isAllowed);
  let error: PdfError | undefined;
  let isCut = false;
  let count = 0;

  for (const stream of streams) {
    // What others share is not a picture yet
    count = 0;

    for (const segment of readSegments(stream)) {
      count++;
      isCut ||= segment.isCut;

      try {
        picture.read(segment);
      } catch (problem) {
        // The rest is most often better than nothing
        if (!(problem instanceof PdfError) || problem.code !== "invalid-file") {
          throw problem;
        }

        error ??= problem;
      }
    }
  }

  if (count === 0) {
    throw damaged("nothing in it makes sense");
  }

  if (error && picture.isEmpty) {
    throw error;
  }

  return {
    pixels: pack(picture.page),
    problem: error ?? (isCut ? damaged("it ends too early") : undefined),
  };
}

function pack({ width, height, data }: Bitmap): Uint8Array {
  const size = rowSize(width, 1);
  const pixels = new Uint8Array(size * height).fill(0xff);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[y * width + x]) {
        pixels[y * size + (x >> 3)] ^= 0x80 >> (x & 7);
      }
    }
  }

  return pixels;
}

/** Segments until the end of the page, or until the data makes no sense (7.2). */
function* readSegments(data: Uint8Array): Generator<Segment> {
  const reader = new BitReader(data);

  if (SIGNATURE.every((byte, i) => data[i] === byte)) {
    // It also has the number of pages, if that is known
    reader.at = (data[8] & 2 ? 9 : 13) * 8;
  }

  for (;;) {
    const segment = readSegment(reader);

    if (!segment || segment.type === END_OF_PAGE || segment.type === END_OF_FILE) {
      return;
    }

    yield segment;
  }
}

function readSegment(reader: BitReader): Segment | undefined {
  // At the end, there can be some bytes that mean nothing
  if (reader.at / 8 + 11 > reader.data.length) {
    return undefined;
  }

  try {
    const number = reader.bits(32);
    const flags = reader.bits(8);
    const count = readCount(reader);
    const size = number <= 256 ? 8 : number <= 65536 ? 16 : 32;
    const refersTo: number[] = [];

    for (let i = 0; i < count; i++) {
      refersTo.push(reader.bits(size));
    }

    // The number of the page. There is only one
    reader.bits(flags & 0x40 ? 32 : 8);

    const length = reader.bits(32);
    const start = reader.at >> 3;
    const rest = reader.data.subarray(start);
    const data = length === UNKNOWN ? withoutLength(rest) : rest.subarray(0, length);

    reader.at += data.length * 8;

    const isCut = length !== UNKNOWN && data.length < length;

    return { number, type: flags & 63, refersTo, data, isCut };
  } catch {
    return undefined;
  }
}

/** To how many other segments one refers. Behind it are bits that say which of them are not needed again */
function readCount(reader: BitReader): number {
  let count = reader.bits(3);

  if (count < 7) {
    reader.bits(5);
  } else {
    count = reader.bits(29);
    reader.at += Math.ceil((count + 1) / 8) * 8;
  }

  return count;
}

/**
 * A region that was written before its size was known. It ends with a mark, and then the number of its
 * rows (7.2.7).
 */
function withoutLength(rest: Uint8Array): Uint8Array {
  const isFax = rest[REGION_HEADER] & 1;
  const [first, second] = isFax ? [0, 0] : [0xff, 0xac];

  for (let at = REGION_HEADER + 1; at < rest.length - 5; at++) {
    if (rest[at] === first && rest[at + 1] === second) {
      const data = rest.slice(0, at + 6);

      // In front, the height can be more than that
      return data.copyWithin(4, at + 2);
    }
  }

  return rest;
}

/** Pixels that the picture chooses to look at */
function readNeighbors(reader: BitReader, count: number): Neighbor[] {
  const signed = (): number => (reader.bits(8) << 24) >> 24;

  return Array.from({ length: count }, () => [signed(), signed()] as const);
}

interface Region {
  width: number;
  height: number;
  x: number;
  y: number;
  operator: Operator;
}

const readRegion = (reader: BitReader): Region => ({
  width: reader.bits(32),
  height: reader.bits(32),
  x: reader.bits(32) | 0,
  y: reader.bits(32) | 0,
  operator: reader.bits(8) & 7,
});

class Picture {
  readonly page: Bitmap;
  private readonly budget: PixelBudget;
  private background = 0;
  private readonly dictionaries = new Map<number, Dictionary>();
  private readonly patterns = new Map<number, Bitmap[]>();
  private readonly tables = new Map<number, HuffmanTable>();
  /** Pictures that are not for the page, but others are made of them */
  private readonly regions = new Map<number, Bitmap>();

  constructor(width: number, height: number, isAllowed?: boolean) {
    this.budget = new PixelBudget(width * height, isAllowed);
    this.page = new Bitmap(width, height, this.budget);
  }

  get isEmpty(): boolean {
    return this.page.data.every(pixel => pixel === this.background);
  }

  read(segment: Segment): void {
    const reader = new BitReader(segment.data);

    switch (segment.type) {
      case 0:
        this.dictionaries.set(segment.number, this.readDictionary(segment, reader));
        break;
      case 4:
      case 6:
      case 7:
        this.drawRegion(segment, reader, bitmap => this.readText(segment, reader, bitmap));
        break;
      case 16:
        this.patterns.set(segment.number, this.readPatterns(reader));
        break;
      case 20:
      case 22:
      case 23:
        this.drawRegion(segment, reader, bitmap => this.readHalftone(segment, reader, bitmap));
        break;
      case 36:
      case 38:
      case 39:
        this.drawRegion(segment, reader, bitmap => readGenericRegion(reader, bitmap));
        break;
      case 40:
      case 42:
      case 43:
        this.drawRegion(segment, reader, (bitmap, region) =>
          this.readRefinement(segment, reader, bitmap, region),
        );
        break;
      case 48:
        // The size is that of the picture in the PDF file. The rest is the color that it begins with
        reader.at = 16 * 8;
        this.background = (reader.bits(8) >> 2) & 1;
        this.page.data.fill(this.background);
        break;
      case 53:
        this.tables.set(segment.number, readTable(segment.data));
        break;
    }
  }

  private drawRegion(
    { number, type }: Segment,
    reader: BitReader,
    decode: (bitmap: Bitmap, region: Region) => void,
  ): void {
    const region = readRegion(reader);
    const bitmap = new Bitmap(region.width, region.height, this.budget);

    try {
      decode(bitmap, region);
    } finally {
      // Also if only the first part of it can be read
      if (type & 3) {
        this.page.draw(bitmap, region.x, region.y, region.operator);
      } else {
        this.regions.set(number, bitmap);
      }
    }
  }

  /** The letters of all dictionaries that a segment refers to */
  private symbolsFor({ refersTo }: Segment): Bitmap[] {
    return refersTo.flatMap(number => this.dictionaries.get(number)?.symbols ?? []);
  }

  /** Gives the tables that a segment has chosen: standard ones, or the next one that it refers to. */
  private tableChooser({
    refersTo,
  }: Segment): (choice: number, standard: number[]) => HuffmanTable {
    const own = refersTo.flatMap(number => this.tables.get(number) ?? []);

    return (choice, standard) => {
      const table = choice < standard.length ? standardTable(standard[choice]) : own.shift();

      if (!table) {
        throw damaged("a table is missing");
      }

      return table;
    };
  }

  /** 7.4.2 */
  private readDictionary(segment: Segment, reader: BitReader): Dictionary {
    const flags = reader.bits(16);
    const [isHuffman, isRefined] = [(flags & 1) === 1, (flags & 2) !== 0];
    const template = (flags >> 10) & 3;
    const refinementTemplate = (flags >> 12) & 1;
    const neighbors = readNeighbors(reader, isHuffman ? 0 : neighborCount(template));
    const refinementNeighbors = readNeighbors(reader, isRefined && !refinementTemplate ? 2 : 0);
    const [exportCount, newCount] = [reader.bits(32), reader.bits(32)];
    const choose = this.tableChooser(segment);
    const before = segment.refersTo
      .flatMap(number => this.dictionaries.get(number)?.contexts ?? [])
      .at(-1);
    const contexts =
      flags & 0x100 && before
        ? { generic: before.generic.slice(), refinement: before.refinement.slice() }
        : { generic: pixelContexts(), refinement: pixelContexts() };
    const symbols = readSymbols(
      reader.data.subarray(reader.align()),
      {
        known: this.symbolsFor(segment),
        newCount,
        exportCount,
        tables: isHuffman
          ? {
              height: choose((flags >> 2) & 3, [4, 5]),
              width: choose((flags >> 4) & 3, [2, 3]),
              size: choose((flags >> 6) & 1, [1]),
              count: choose((flags >> 7) & 1, [1]),
            }
          : undefined,
        generic: { template, neighbors, contexts: contexts.generic },
        refinement: isRefined
          ? {
              template: refinementTemplate,
              neighbors: refinementNeighbors,
              contexts: contexts.refinement,
            }
          : undefined,
      },
      this.budget,
    );

    return { symbols, contexts: flags & 0x200 ? contexts : undefined };
  }

  /** 7.4.3 */
  private readText(segment: Segment, reader: BitReader, bitmap: Bitmap): void {
    const flags = reader.bits(16);
    const [isHuffman, isRefined] = [(flags & 1) === 1, (flags & 2) !== 0];
    const stripSize = (flags >> 2) & 3;
    const template = (flags >> 15) & 1;
    const tableFlags = isHuffman ? reader.bits(16) : 0;
    const neighbors = readNeighbors(reader, isRefined && !template ? 2 : 0);
    const count = reader.bits(32);
    const symbols = this.symbolsFor(segment);
    const choose = this.tableChooser(segment);
    const numbers = isHuffman
      ? huffmanNumbers(
          reader,
          {
            firstStep: choose(tableFlags & 3, [6, 7]),
            step: choose((tableFlags >> 2) & 3, [8, 9, 10]),
            lineStep: choose((tableFlags >> 4) & 3, [11, 12, 13]),
            refinedWidth: choose((tableFlags >> 6) & 3, [14, 15]),
            refinedHeight: choose((tableFlags >> 8) & 3, [14, 15]),
            refinedX: choose((tableFlags >> 10) & 3, [14, 15]),
            refinedY: choose((tableFlags >> 12) & 3, [14, 15]),
            refinedSize: choose((tableFlags >> 14) & 1, [1]),
          },
          readSymbolCodes(reader, symbols.length),
          stripSize,
        )
      : arithmeticNumbers(
          new ArithmeticDecoder(reader.data, reader.align()),
          bitsFor(symbols.length),
        );

    if ((flags >> 9) & 1) {
      bitmap.data.fill(1);
    }

    drawText(
      bitmap,
      numbers,
      {
        count,
        strip: 1 << stripSize,
        symbols,
        corner: (flags >> 4) & 3,
        isTurned: (flags & 0x40) !== 0,
        operator: (flags >> 7) & 3,
        // Five bits with a sign
        gap: (flags << 17) >> 27,
        refinement: isRefined ? { template, neighbors, contexts: pixelContexts() } : undefined,
      },
      this.budget,
    );
  }

  /** 7.4.4 */
  private readPatterns(reader: BitReader): Bitmap[] {
    const flags = reader.bits(8);
    const [width, height] = [reader.bits(8), reader.bits(8)];
    const count = reader.bits(32) + 1;
    const template = (flags >> 1) & 3;
    // All patterns are next to each other in one picture
    const all = new Bitmap(width * count, height, this.budget);

    if (width === 0 || height === 0) {
      throw damaged("a pattern has no size");
    }

    readGeneric(reader, all, (flags & 1) === 1, {
      template,
      neighbors: usualNeighbors(template, [-width, 0]),
    });

    return Array.from({ length: count }, (_, i) =>
      all.crop(i * width, 0, width, height, this.budget),
    );
  }

  /** 7.4.5 and 6.6 */
  private readHalftone(segment: Segment, reader: BitReader, bitmap: Bitmap): void {
    const flags = reader.bits(8);
    const [width, height] = [reader.bits(32), reader.bits(32)];
    const [left, top] = [reader.bits(32) | 0, reader.bits(32) | 0];
    const [stepX, stepY] = [reader.bits(16), reader.bits(16)];
    const patterns = segment.refersTo.flatMap(number => this.patterns.get(number) ?? []);
    const template = (flags >> 1) & 3;
    const operator = (flags >> 4) & 7;
    const size = { width, height, bits: bitsFor(patterns.length) };

    if (patterns.length === 0) {
      throw damaged("it has no patterns");
    }

    if (flags >> 7) {
      bitmap.data.fill(1);
    }

    const [{ width: patternWidth, height: patternHeight }] = patterns;
    // The grid can be turned
    const placeOf = (column: number, row: number): Neighbor => [
      (left + row * stepY + column * stepX) >> 8,
      (top + row * stepX - column * stepY) >> 8,
    ];
    let skip: Bitmap | undefined;

    if (flags & 8) {
      skip = new Bitmap(width, height, this.budget);

      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          const [x, y] = placeOf(column, row);
          const isOutside =
            x + patternWidth <= 0 ||
            x >= bitmap.width ||
            y + patternHeight <= 0 ||
            y >= bitmap.height;

          skip.data[row * width + column] = isOutside ? 1 : 0;
        }
      }
    }

    const start = reader.align();
    const options = {
      template,
      neighbors: usualNeighbors(template, [template < 2 ? 3 : 2, -1]),
      skip,
    };
    const decoder = new ArithmeticDecoder(reader.data, start);
    const contexts = pixelContexts();
    let at = start;
    const values = decodeGrays(
      size,
      plane => {
        if (flags & 1) {
          at += decodeFaxBitmap(reader.data.subarray(at), plane).end;
        } else {
          decodeGeneric(decoder, contexts, plane, options);
        }
      },
      this.budget,
    );

    this.budget.take(width * (patternWidth + 1), height * (patternHeight + 1));

    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const pattern = patterns[Math.min(values[row * width + column], patterns.length - 1)];
        const [x, y] = placeOf(column, row);

        bitmap.draw(pattern, x, y, operator);
      }
    }
  }

  /** 7.4.7 */
  private readRefinement(
    { refersTo }: Segment,
    reader: BitReader,
    bitmap: Bitmap,
    { x, y, width, height }: Region,
  ): void {
    const flags = reader.bits(8);
    const template = flags & 1;
    const options: RefinementOptions = {
      template,
      neighbors: readNeighbors(reader, template ? 0 : 2),
      hasSameRows: (flags & 2) !== 0,
    };
    // Without another picture, it changes what is on the page
    const old =
      refersTo.map(number => this.regions.get(number)).find(Boolean) ??
      this.page.crop(x, y, width, height, this.budget);

    decodeRefinement(
      new ArithmeticDecoder(reader.data, reader.align()),
      pixelContexts(),
      bitmap,
      old,
      [0, 0],
      options,
    );
  }
}

/** The pixels that a template looks at, if only the first one is special */
const usualNeighbors = (template: number, first: Neighbor): Neighbor[] =>
  [first, [-3, -1] as const, [2, -2] as const, [-2, -2] as const].slice(0, neighborCount(template));

function readGeneric(
  reader: BitReader,
  bitmap: Bitmap,
  isFax: boolean,
  options: GenericOptions,
): void {
  const start = reader.align();

  if (isFax) {
    if (!decodeFaxBitmap(reader.data.subarray(start), bitmap).isWhole) {
      throw damaged("rows are missing");
    }
  } else {
    decodeGeneric(new ArithmeticDecoder(reader.data, start), pixelContexts(), bitmap, options);
  }
}

/** 7.4.6 */
function readGenericRegion(reader: BitReader, bitmap: Bitmap): void {
  const flags = reader.bits(8);
  const isFax = (flags & 1) === 1;
  const template = (flags >> 1) & 3;

  if (flags & 16 && !isFax && template === 0) {
    throw new PdfError("unsupported", "JBIG2 pictures with the extended template cannot be read");
  }

  readGeneric(reader, bitmap, isFax, {
    template,
    neighbors: readNeighbors(reader, isFax ? 0 : neighborCount(template)),
    hasSameRows: (flags & 8) !== 0,
  });
}
