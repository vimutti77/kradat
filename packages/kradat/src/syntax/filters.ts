/** Stream filters (ISO 32000-1, 7.4). Images keep the filters that only image formats use. */

import { ByteBuffer } from "./bytes";
import { CHAR_CLASS, HEX_VALUE, SPACE } from "./chars";
import { PdfError } from "./errors";
import { optionsOf, reporterOf } from "./options";
import { deref, type PdfDict, PdfName, PdfStream, toDict } from "./values";
import { inflate } from "./zlib";

/** Decoded streams larger than this are refused, unless the caller sets another limit */
export const DEFAULT_MAX_DECODED_SIZE = 1 << 29;

/** Short names, which are meant for inline images but also turn up elsewhere */
const ABBREVIATIONS: Record<string, string> = {
  A85: "ASCII85Decode",
  AHx: "ASCIIHexDecode",
  CCF: "CCITTFaxDecode",
  DCT: "DCTDecode",
  Fl: "FlateDecode",
  LZW: "LZWDecode",
  RL: "RunLengthDecode",
};

type Decoder = (data: Uint8Array, params: PdfDict | undefined, limit: number) => Uint8Array;

const DECODERS: Record<string, Decoder> = {
  ASCII85Decode: (data, _, limit) => decodeAscii85(data, limit),
  ASCIIHexDecode: data => decodeAsciiHex(data),
  // Decrypted when the stream was read
  Crypt: data => data,
  FlateDecode: (data, params, limit) => undoPredictor(inflate(data, limit), params),
  LZWDecode: (data, params, limit) =>
    undoPredictor(decodeLzw(data, params?.number("EarlyChange") ?? 1, limit), params),
  RunLengthDecode: (data, _, limit) => decodeRunLength(data, limit),
};

export interface Filter {
  readonly name: string;
  readonly params: PdfDict | undefined;
}

/** The filters of a stream, in the order in which to undo them. */
export function filtersOf(dict: PdfDict): Filter[] {
  const filter = dict.get("Filter") ?? dict.get("F");
  const params = dict.get("DecodeParms") ?? dict.get("DP");
  const names = Array.isArray(filter) ? filter.map(deref) : [filter];

  return names.flatMap((name, i) =>
    name instanceof PdfName
      ? {
          name: ABBREVIATIONS[name.text] ?? name.text,
          params: toDict(Array.isArray(params) ? params[i] : i === 0 ? params : undefined),
        }
      : [],
  );
}

/**
 * A stream without the filter that chooses how it is encrypted (7.4.10). The filter names one of the methods of its file, so it
 * means nothing in another one. With another protection, the stream would not be encrypted at all.
 */
export function withoutCrypt(stream: PdfStream): PdfStream {
  const filters = filtersOf(stream.dict);
  const left = filters.filter(({ name }) => name !== "Crypt");

  if (left.length === filters.length) {
    return stream;
  }

  const names = left.map(({ name }) => PdfName.of(name));
  const params = left.map(filter => filter.params ?? null);
  const dict = stream.dict
    .clone()
    .set("Filter", names.length > 0 ? names : undefined)
    .set("DecodeParms", params.some(Boolean) ? params : undefined);

  return new PdfStream(dict, stream.data);
}

/** The data of a stream, without its filters */
export interface DecodedStream {
  /** The bytes */
  readonly data: Uint8Array;
  /** The image format that the data still has, such as `DCTDecode` */
  readonly imageFilter?: Filter;
}

export interface DecodeStreamOptions {
  /**
   * The maximum number of unpacked bytes, because a small file can unpack to a very large one.
   * Defaults to 512 MB
   */
  maxSize?: number;
}

/**
 * Decode the filters of a stream, up to a filter that only an image decoder can decode.
 *
 * @param stream A stream, such as the content of a page
 */
export function decodeStream(stream: PdfStream, options: DecodeStreamOptions = {}): DecodedStream {
  const { maxSize = DEFAULT_MAX_DECODED_SIZE } = optionsOf(options, reporterOf());
  let { data } = stream;

  // There would be no limit
  if (Number.isNaN(maxSize)) {
    throw new PdfError("invalid-use", "The maxSize of a stream cannot be NaN");
  }

  for (const filter of filtersOf(stream.dict)) {
    const decoder = DECODERS[filter.name];

    if (!decoder) {
      return { data, imageFilter: filter };
    }

    data = decoder(data, filter.params, maxSize);

    if (data.length > maxSize) {
      throw new PdfError("too-large", `A stream decodes to more than ${maxSize} bytes`);
    }
  }

  return { data };
}

const LZW_CLEAR = 256;
const LZW_END = 257;

function decodeLzw(data: Uint8Array, earlyChange: number, limit: number): Uint8Array {
  const output = new ByteBuffer(data.length * 2, limit);
  // Each code stands for a part of the output: where it starts, and how long it is
  const starts = new Uint32Array(4097);
  const lengths = new Uint32Array(4097);
  let nextCode = 258;
  let width = 9;
  let previousStart = -1;
  let previousLength = 0;
  let bits = 0;
  let bitCount = 0;

  for (const byte of data) {
    bits = ((bits << 8) | byte) & 0xffffff;
    bitCount += 8;

    if (bitCount < width) {
      continue;
    }

    bitCount -= width;

    const code = (bits >> bitCount) & ((1 << width) - 1);

    if (code === LZW_END) {
      break;
    }

    if (code === LZW_CLEAR) {
      nextCode = 258;
      width = 9;
      previousStart = -1;
      continue;
    }

    const start = output.length;

    if (code < 256) {
      output.push(code);
    } else if (code < nextCode) {
      copyWithin(output, starts[code], lengths[code]);
    } else if (code === nextCode && previousStart >= 0) {
      copyWithin(output, previousStart, previousLength);
      copyWithin(output, start, 1);
    } else {
      // The data is damaged from here on
      break;
    }

    if (previousStart >= 0 && nextCode < 4096) {
      // The entry before, and one byte more: the first of this one, which follows it
      starts[nextCode] = previousStart;
      lengths[nextCode] = previousLength + 1;
      nextCode++;
    }

    if (nextCode + earlyChange >= 1 << width && width < 12) {
      width++;
    }

    previousStart = start;
    previousLength = output.length - start;
  }

  return output.finish();
}

function copyWithin(output: ByteBuffer, start: number, length: number): void {
  const buffer = output.reserve(length);

  buffer.copyWithin(output.length, start, start + length);
  output.length += length;
}

function decodeRunLength(data: Uint8Array, limit: number): Uint8Array {
  const output = new ByteBuffer(data.length * 2, limit);

  for (let i = 0; i < data.length && data[i] !== 128;) {
    const length = data[i++];

    if (length < 128) {
      output.append(data.subarray(i, i + length + 1));
      i += length + 1;
    } else {
      const count = 257 - length;

      output.reserve(count).fill(data[i++] ?? 0, output.length, output.length + count);
      output.length += count;
    }
  }

  return output.finish();
}

function decodeAsciiHex(data: Uint8Array): Uint8Array {
  const digits: number[] = [];

  for (const byte of data) {
    if (byte === 0x3e) {
      break;
    }

    if (HEX_VALUE[byte] >= 0) {
      digits.push(HEX_VALUE[byte]);
    }
  }

  return Uint8Array.from(
    { length: Math.ceil(digits.length / 2) },
    (_, i) => digits[i * 2] * 16 + (digits[i * 2 + 1] ?? 0),
  );
}

function decodeAscii85(data: Uint8Array, limit: number): Uint8Array {
  const output = new ByteBuffer(data.length * 2, limit);
  let value = 0;
  let count = 0;

  const flush = (bytes: number): void => {
    for (let i = 0; i < bytes; i++) {
      output.push(Math.floor(value / 256 ** (3 - i)) & 0xff);
    }

    value = 0;
    count = 0;
  };

  // Some writers start with <~, as Adobe's tools do
  let start = 0;

  while (CHAR_CLASS[data[start] ?? 0x21] === SPACE) {
    start++;
  }

  start += data[start] === 0x3c && data[start + 1] === 0x7e ? 2 : 0;

  for (let i = start; i < data.length && data[i] !== 0x7e; i++) {
    const byte = data[i];

    if (byte === 0x7a && count === 0) {
      flush(4);
    } else if (byte >= 0x21 && byte <= 0x75) {
      value = value * 85 + byte - 0x21;

      if (++count === 5) {
        flush(4);
      }
    }
  }

  if (count > 1) {
    const bytes = count - 1;

    while (count++ < 5) {
      value = value * 85 + 84;
    }

    flush(bytes);
  }

  return output.finish();
}

/** Undo the prediction of bytes from their neighbors, by TIFF or PNG rules (7.4.4.4). */
function undoPredictor(data: Uint8Array, params: PdfDict | undefined): Uint8Array {
  const predictor = params?.number("Predictor") ?? 1;

  if (!params || predictor < 2) {
    return data;
  }

  const clamp = (value: number | undefined, fallback: number, max: number): number =>
    value !== undefined && value >= 1 && value <= max ? Math.floor(value) : fallback;
  const colors = clamp(params.number("Colors"), 1, 256);
  const bitsPerComponent = clamp(params.number("BitsPerComponent"), 8, 16);
  const columns = clamp(params.number("Columns"), 1, 1 << 26);
  const pixelBytes = Math.ceil((colors * bitsPerComponent) / 8);
  // In damaged files, a row can be longer than all of the data, and too long for the memory
  const rowBytes = Math.min(
    Math.ceil((colors * bitsPerComponent * columns) / 8),
    Math.max(1, data.length),
  );

  return predictor === 2
    ? undoTiffPredictor(data, rowBytes, colors, bitsPerComponent)
    : undoPngPredictor(data, rowBytes, pixelBytes);
}

function undoTiffPredictor(
  data: Uint8Array,
  rowBytes: number,
  colors: number,
  bits: number,
): Uint8Array {
  const out = data.slice();

  for (let row = 0; row < out.length; row += rowBytes) {
    const end = Math.min(row + rowBytes, out.length);

    if (bits === 8) {
      for (let i = row + colors; i < end; i++) {
        out[i] += out[i - colors];
      }
    } else if (bits === 16) {
      for (let i = row + colors * 2; i + 1 < end; i += 2) {
        const left = i - colors * 2;
        const sum = (out[i] << 8) + out[i + 1] + (out[left] << 8) + out[left + 1];

        out[i] = sum >> 8;
        out[i + 1] = sum;
      }
    } else {
      undoTiffBits(out.subarray(row, end), colors, bits);
    }
  }

  return out;
}

/** For samples of 1, 2 or 4 bits, which share bytes */
function undoTiffBits(row: Uint8Array, colors: number, bits: number): void {
  const mask = (1 << bits) - 1;
  const left = new Uint8Array(colors);
  const samples = Math.floor((row.length * 8) / bits);

  for (let i = 0; i < samples; i++) {
    const at = (i * bits) >> 3;
    const shift = 8 - bits - ((i * bits) & 7);
    const sample = (((row[at] >> shift) & mask) + left[i % colors]) & mask;

    left[i % colors] = sample;
    row[at] = (row[at] & ~(mask << shift)) | (sample << shift);
  }
}

/** Every row starts with a byte that names its predictor. */
export function undoPngPredictor(
  data: Uint8Array,
  rowBytes: number,
  pixelBytes: number,
): Uint8Array {
  const rows = Math.ceil(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  let length = 0;

  for (let y = 0; y < rows; y++) {
    const source = data.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    const row = out.subarray(y * rowBytes, y * rowBytes + source.length);
    const above = y > 0 ? out.subarray((y - 1) * rowBytes, y * rowBytes) : new Uint8Array(rowBytes);

    length += source.length;
    row.set(source);

    switch (data[y * (rowBytes + 1)]) {
      case 1:
        for (let i = pixelBytes; i < row.length; i++) {
          row[i] += row[i - pixelBytes];
        }
        break;
      case 2:
        for (let i = 0; i < row.length; i++) {
          row[i] += above[i];
        }
        break;
      case 3:
        for (let i = 0; i < row.length; i++) {
          row[i] += ((i < pixelBytes ? 0 : row[i - pixelBytes]) + above[i]) >> 1;
        }
        break;
      case 4:
        for (let i = 0; i < row.length; i++) {
          row[i] +=
            i < pixelBytes ? above[i] : paeth(row[i - pixelBytes], above[i], above[i - pixelBytes]);
        }
        break;
      default:
    }
  }

  return out.subarray(0, length);
}

/** Whichever neighbor is closest to left + above - corner */
function paeth(left: number, above: number, corner: number): number {
  const toLeft = Math.abs(above - corner);
  const toAbove = Math.abs(left - corner);
  const toCorner = Math.abs(left + above - 2 * corner);

  return toLeft <= toAbove && toLeft <= toCorner ? left : toAbove <= toCorner ? above : corner;
}
