/**
 * Deflate compression (RFC 1951) in its zlib wrapping (RFC 1950).
 *
 * For pages that forbid WebAssembly, and for damaged data: PDF files need what can still be read
 * of it, and what JavaScript runtimes have built in gives nothing at all. `zlib.ts` uses that, or
 * `flate-wasm.ts`, for everything else.
 *
 * `scripts/wasm/flate.as.ts` does the same for WebAssembly, and has to give the same bytes. So
 * change both.
 */

import { ByteBuffer } from "./bytes";

const MAX_BITS = 15;
const END_OF_BLOCK = 256;

/** The order in which the lengths of the length codes are stored (3.2.7) */
const LENGTH_CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Smallest value and number of extra bits, for each code of a length or distance (3.2.5) */
interface Ranges {
  base: Uint16Array;
  extra: Uint8Array;
}

/** The extra bits grow by one every `step` codes. */
function makeRanges(count: number, first: number, step: number): Ranges {
  const base = new Uint16Array(count);
  const extra = new Uint8Array(count);

  for (let code = 0, value = first; code < count; code++) {
    extra[code] = Math.max(0, Math.floor(code / step) - 1);
    base[code] = value;
    value += 1 << extra[code];
  }

  return { base, extra };
}

const LENGTHS = makeRanges(29, 3, 4);
const DISTANCES = makeRanges(30, 1, 2);

// The longest length has a code of its own, without extra bits
LENGTHS.base[28] = 258;
LENGTHS.extra[28] = 0;

const FIXED_LENGTHS = new Uint8Array(288).fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280);
FIXED_LENGTHS.fill(8, 280);
const FIXED_DISTANCE_LENGTHS = new Uint8Array(30).fill(5);

/**
 * The code of every symbol, from the lengths of the codes (3.2.2).
 * The first bit of a code is its lowest here, which is how Deflate stores them.
 */
function codesOf(lengths: Uint8Array): Uint16Array {
  const next = new Uint16Array(MAX_BITS + 2);
  const codes = new Uint16Array(lengths.length);

  for (const length of lengths) {
    next[length + 1] += length > 0 ? 1 : 0;
  }

  for (let bits = 1; bits <= MAX_BITS; bits++) {
    // Codes of one length follow those that are a bit shorter
    next[bits] = (next[bits - 1] + next[bits]) << 1;
  }

  for (let symbol = 0; symbol < lengths.length; symbol++) {
    let code = lengths[symbol] > 0 ? next[lengths[symbol]]++ : 0;

    for (let i = 0; i < lengths[symbol]; i++) {
      codes[symbol] = (codes[symbol] << 1) | (code & 1);
      code >>= 1;
    }
  }

  return codes;
}

// ─── Decompression ───────────────────────────────────────────────────────────

/** Codes up to this length are found with one look at a table */
const FAST_BITS = 10;

/** Finds the symbol for the next bits. */
class Decoder {
  /** For the next FAST_BITS bits: symbol × 16 + length of its code, or 0 */
  readonly fast = new Uint16Array(1 << FAST_BITS);
  /** Longer codes, by code × 16 + length */
  readonly slow = new Map<number, number>();
  /** Whether no two codes start with the same bits */
  readonly valid: boolean;

  constructor(lengths: Uint8Array) {
    const codes = codesOf(lengths);
    let used = 0;

    for (let symbol = 0; symbol < lengths.length; symbol++) {
      const length = lengths[symbol];

      if (length === 0) {
        continue;
      }

      used += 1 << (MAX_BITS - length);

      if (length > FAST_BITS) {
        this.slow.set(codes[symbol] * 16 + length, symbol);
        continue;
      }

      for (let bits = codes[symbol]; bits < this.fast.length; bits += 1 << length) {
        this.fast[bits] = symbol * 16 + length;
      }
    }

    this.valid = used <= 1 << MAX_BITS;
  }

  /** The entry for these bits as in `fast`, or 0 if no code starts with them. */
  find(bits: number): number {
    const entry = this.fast[bits & ((1 << FAST_BITS) - 1)];

    if (entry !== 0) {
      return entry;
    }

    for (let length = FAST_BITS + 1; length <= MAX_BITS; length++) {
      const symbol = this.slow.get((bits & ((1 << length) - 1)) * 16 + length);

      if (symbol !== undefined) {
        return symbol * 16 + length;
      }
    }

    return 0;
  }
}

let fixedDecoders: [Decoder, Decoder] | undefined;

class Inflater {
  private bits = 0;
  private bitCount = 0;

  constructor(
    private readonly data: Uint8Array,
    private pos: number,
    private readonly output: ByteBuffer,
  ) {}

  /** Unpack all blocks. Gives false if the data is damaged or ends too early. */
  run(): boolean {
    for (;;) {
      const last = this.take(1);

      switch (this.take(2)) {
        case 0:
          if (!this.stored()) {
            return false;
          }
          break;
        case 1:
          fixedDecoders ??= [new Decoder(FIXED_LENGTHS), new Decoder(FIXED_DISTANCE_LENGTHS)];

          if (!this.compressed(...fixedDecoders)) {
            return false;
          }
          break;
        case 2: {
          const decoders = this.dynamicDecoders();

          if (!decoders || !this.compressed(...decoders)) {
            return false;
          }
          break;
        }
        default:
          return false;
      }

      if (last || this.exhausted) {
        return !this.exhausted;
      }
    }
  }

  /** Whether more bits were taken than there are */
  private get exhausted(): boolean {
    return this.pos - (this.bitCount >> 3) > this.data.length;
  }

  /** Have at least 25 bits ready. Behind the end come zeros. */
  private fill(): void {
    while (this.bitCount <= 24) {
      const byte = this.pos < this.data.length ? this.data[this.pos] : 0;

      this.pos++;
      this.bits |= byte << this.bitCount;
      this.bitCount += 8;
    }
  }

  private take(count: number): number {
    this.fill();

    const value = this.bits & ((1 << count) - 1);

    this.bits >>>= count;
    this.bitCount -= count;

    return value;
  }

  private stored(): boolean {
    // Starts at the next whole byte
    this.pos -= this.bitCount >> 3;
    this.bits = 0;
    this.bitCount = 0;

    const { data, pos } = this;
    const length = data[pos] | (data[pos + 1] << 8);
    const check = data[pos + 2] | (data[pos + 3] << 8);

    if (pos + 4 > data.length || (length ^ check) !== 0xffff) {
      return false;
    }

    this.output.append(data.subarray(pos + 4, pos + 4 + length));
    this.pos += 4 + length;

    return this.pos <= data.length;
  }

  private dynamicDecoders(): [Decoder, Decoder] | undefined {
    const literals = this.take(5) + 257;
    const distances = this.take(5) + 1;
    const count = this.take(4) + 4;
    const lengthLengths = new Uint8Array(19);

    for (let i = 0; i < count; i++) {
      lengthLengths[LENGTH_CODE_ORDER[i]] = this.take(3);
    }

    const decoder = new Decoder(lengthLengths);
    const lengths = new Uint8Array(literals + distances);

    for (let i = 0; i < lengths.length;) {
      this.fill();

      const entry = decoder.find(this.bits);
      const symbol = entry >> 4;

      if (entry === 0 || this.exhausted) {
        return undefined;
      }

      this.take(entry & 15);

      if (symbol < 16) {
        lengths[i++] = symbol;
      } else {
        // 16 repeats the length before, 17 and 18 repeat zero
        const repeated = symbol === 16 ? lengths[i - 1] : 0;
        const times =
          symbol === 16 ? 3 + this.take(2) : symbol === 17 ? 3 + this.take(3) : 11 + this.take(7);

        lengths.fill(repeated, i, i + times);
        i += times;
      }
    }

    const decoders: [Decoder, Decoder] = [
      new Decoder(lengths.subarray(0, literals)),
      new Decoder(lengths.subarray(literals)),
    ];

    return decoder.valid && decoders.every(({ valid }) => valid) ? decoders : undefined;
  }

  private compressed(literals: Decoder, distances: Decoder): boolean {
    const { data, output } = this;
    const { fast } = literals;
    const fastMask = fast.length - 1;
    let buffer = output.reserve(0);
    let { length } = output;
    let { pos, bits, bitCount } = this;

    // Local copies of the state make this loop several times as fast
    const finish = (ok: boolean): boolean => {
      output.length = length;
      this.pos = pos;
      this.bits = bits;
      this.bitCount = bitCount;

      return ok && !this.exhausted;
    };

    for (;;) {
      while (bitCount <= 24) {
        bits |= (pos < data.length ? data[pos] : 0) << bitCount;
        pos++;
        bitCount += 8;
      }

      let entry = fast[bits & fastMask] || literals.find(bits);

      bits >>>= entry & 15;
      bitCount -= entry & 15;

      if (entry === 0 || pos - (bitCount >> 3) > data.length) {
        return finish(false);
      }

      const symbol = entry >> 4;

      if (symbol < END_OF_BLOCK) {
        if (length === buffer.length) {
          output.length = length;
          buffer = output.reserve(1);
        }

        buffer[length++] = symbol;
        continue;
      }

      if (symbol === END_OF_BLOCK) {
        return finish(true);
      }

      const lengthCode = symbol - 257;

      if (lengthCode >= LENGTHS.base.length) {
        return finish(false);
      }

      const lengthBits = LENGTHS.extra[lengthCode];
      const count = LENGTHS.base[lengthCode] + (bits & ((1 << lengthBits) - 1));

      bits >>>= lengthBits;
      bitCount -= lengthBits;

      while (bitCount <= 24) {
        bits |= (pos < data.length ? data[pos] : 0) << bitCount;
        pos++;
        bitCount += 8;
      }

      entry = distances.find(bits);

      const distanceCode = entry >> 4;

      if (entry === 0 || distanceCode >= DISTANCES.base.length) {
        return finish(false);
      }

      bits >>>= entry & 15;
      bitCount -= entry & 15;

      while (bitCount <= 24) {
        bits |= (pos < data.length ? data[pos] : 0) << bitCount;
        pos++;
        bitCount += 8;
      }

      const distanceBits = DISTANCES.extra[distanceCode];
      const distance = DISTANCES.base[distanceCode] + (bits & ((1 << distanceBits) - 1));

      bits >>>= distanceBits;
      bitCount -= distanceBits;

      if (distance > length || pos - (bitCount >> 3) > data.length) {
        return finish(false);
      }

      if (length + count > buffer.length) {
        output.length = length;
        buffer = output.reserve(count);
      }

      // Byte by byte, because a copy can overlap itself
      for (let end = length + count; length < end; length++) {
        buffer[length] = buffer[length - distance];
      }
    }
  }
}

/**
 * Decompress zlib data. Of damaged data, gives what comes before the damage.
 *
 * @param limit Throws `too-large` when more bytes than this come out
 */
export function inflate(data: Uint8Array, limit = Infinity): Uint8Array {
  const attempt = (start: number): { output: ByteBuffer; complete: boolean } => {
    const output = new ByteBuffer(Math.max(1024, data.length * 4), limit);

    return { output, complete: new Inflater(data, start, output).run() };
  };

  const hasHeader = (at: number): boolean =>
    (data[at] & 0x0f) === 8 && ((data[at] << 8) | data[at + 1]) % 31 === 0;

  if (hasHeader(0)) {
    const { output, complete } = attempt(2);

    if (complete || output.length > 0) {
      return output.finish();
    }
  }

  // Line ends in front of the data, a damaged header, or none at all
  const starts = [1, 2].filter(hasHeader).map(at => at + 2);
  let best = new Uint8Array(0);

  for (const start of [...starts, 2, 0]) {
    const { output, complete } = attempt(start);

    if (complete) {
      return output.finish();
    }

    if (output.length > best.length) {
      best = output.finish().slice();
    }
  }

  return best;
}

// ─── Compression ─────────────────────────────────────────────────────────────

const WINDOW_BITS = 15;
const WINDOW = 1 << WINDOW_BITS;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
/**
 * Places are found by a hash of four bytes. With three, most places that it finds are no better than literals. For
 * matches of three bytes, there is only the latest place
 */
const HASH_SIZE = 4;
const HASH_BITS = 16;
const NEAR_BITS = 13;
/**
 * How many earlier places to look at for a match: more is slower and smaller. Data over `SMALL` is nearly always an
 * image, where more places take much time and save little. Lists of numbers, such as tables, need more of them
 */
const SMALL = 1 << 17;
const SMALL_CHAIN = 64;
const LARGE_CHAIN = 12;
/** A match this long is good enough to stop looking */
const GOOD_MATCH = 64;
/** After a match this long, a better one at the next byte is hardly worth the time (RFC 1951, 4) */
const LONG_MATCH = 32;
/** After a match of at least this length, a quarter of the places is enough for a better one */
const FAIR_MATCH = 8;
/** How many places to remember at both ends of a long match */
const EDGE = 16;
/** Literals and matches in a block */
const BLOCK_SIZE = 1 << 15;
/**
 * After so many bytes, a block also ends if it has at least `FAIR_SIZE` of them: other parts of an image need other
 * codes. Those of a new block take about 80 bytes, which is too much for a few long matches
 */
const BLOCK_BYTES = 1 << 17;
const FAIR_SIZE = 1024;

// What literals and matches take, in 1/16 of a bit. See `Costs`
/** How many bytes to look at for a guess */
const SAMPLE = 1 << 15;
/** Equal bytes after so many others become a match, and never literals */
const SHORT_RUN = 4;
/** Literals share their codes with the lengths of matches, so they take a little more than alone */
const SHARED = 8;
const USUAL_LITERAL = 8 << 4;
const USUAL_MATCH = 12 << 4;
/** With fewer of them in a block, their codes say little */
const ENOUGH = 64;

/** The code for a length or distance, by its value */
function codeTable({ base }: Ranges, size: number): Uint8Array {
  const table = new Uint8Array(size);

  for (let code = 0; code < base.length; code++) {
    table.fill(code, base[code]);
  }

  return table;
}

const LENGTH_CODE = codeTable(LENGTHS, MAX_MATCH + 1);
const DISTANCE_CODE = codeTable(DISTANCES, WINDOW + 1);

class BitWriter {
  private bits = 0;
  private bitCount = 0;
  /** That of the output, which has room for what comes next */
  private buffer: Uint8Array = new Uint8Array(0);

  constructor(readonly output: ByteBuffer) {}

  /** Has to be called before writing this many bits. Looking for room at each byte takes long */
  reserve(bits: number): void {
    this.buffer = this.output.reserve(Math.ceil((this.bitCount + bits) / 8));
  }

  /** Write up to 16 bits. */
  put(value: number, count: number): void {
    this.bits |= value << this.bitCount;
    this.bitCount += count;

    while (this.bitCount >= 8) {
      this.buffer[this.output.length++] = this.bits & 0xff;
      this.bits >>>= 8;
      this.bitCount -= 8;
    }
  }

  /** Go on at a whole byte. */
  align(): void {
    if (this.bitCount > 0) {
      this.put(0, 8 - this.bitCount);
    }
  }
}

/** Lengths of the best codes for symbols that occur this often, none above `maxLength`. */
function codeLengths(counts: Uint32Array, maxLength: number): Uint8Array {
  const lengths = new Uint8Array(counts.length);
  const all = new Uint32Array(counts.length);
  let used = 0;

  for (let symbol = 0; symbol < counts.length; symbol++) {
    if (counts[symbol] > 0) {
      // Both in one number, because sorting with a function that compares takes much longer.
      // A block has at most 2^15 tokens, so they fit
      all[used++] = counts[symbol] * 512 + symbol;
    }
  }

  const symbols = all.subarray(0, used).sort();

  if (symbols.length < 2) {
    // A decoder wants at least one code
    lengths[(symbols[0] ?? 0) % 512] = 1;

    return lengths;
  }

  // Join the two rarest nodes until one is left. New nodes come in ascending order,
  // so the rarest is always the next leaf or the next joined node
  const weights = new Uint32Array(symbols.length * 2 - 1);
  const parents = new Uint16Array(weights.length);
  let leaf = 0;
  let joined = symbols.length;

  for (let i = 0; i < symbols.length; i++) {
    weights[i] = symbols[i] >>> 9;
  }

  for (let node = symbols.length; node < weights.length; node++) {
    for (let child = 0; child < 2; child++) {
      const rarest =
        joined >= node || (leaf < symbols.length && weights[leaf] <= weights[joined])
          ? leaf++
          : joined++;

      parents[rarest] = node;
      weights[node] += weights[rarest];
    }
  }

  // Count the leaves at each depth
  const depths = new Uint32Array(weights.length);
  const leavesAt = new Uint32Array(maxLength + 1);

  for (let node = weights.length - 2; node >= 0; node--) {
    depths[node] = depths[parents[node]] + 1;

    if (node < symbols.length) {
      leavesAt[Math.min(depths[node], maxLength)]++;
    }
  }

  // Codes that were cut to maxLength take more room than there is. Move a leaf
  // down to make room for them, until all fit
  let room = 2 ** maxLength;

  for (let length = 1; length <= maxLength; length++) {
    room -= leavesAt[length] * 2 ** (maxLength - length);
  }

  for (; room < 0; room++) {
    let length = maxLength - 1;

    while (leavesAt[length] === 0) {
      length--;
    }

    leavesAt[length]--;
    leavesAt[length + 1] += 2;
    leavesAt[maxLength]--;
  }

  // The rarest symbols get the longest codes
  for (let length = maxLength, i = 0; length > 0; length--) {
    for (let n = leavesAt[length]; n > 0; n--) {
      lengths[symbols[i++] % 512] = length;
    }
  }

  return lengths;
}

/** Lengths of codes as symbols of the length code, with runs shortened (3.2.7) */
function packLengths(lengths: Uint8Array): Array<[symbol: number, extra: number, bits: number]> {
  const packed: Array<[number, number, number]> = [];

  for (let i = 0; i < lengths.length;) {
    const length = lengths[i];
    let run = 1;

    while (run < 138 && lengths[i + run] === length && i + run < lengths.length) {
      run++;
    }

    if (length === 0 && run >= 11) {
      packed.push([18, run - 11, 7]);
    } else if (length === 0 && run >= 3) {
      packed.push([17, run - 3, 3]);
    } else if (run >= 4) {
      run = Math.min(run, 7);
      packed.push([length, 0, 0], [16, run - 4, 2]);
    } else {
      run = 1;
      packed.push([length, 0, 0]);
    }

    i += run;
  }

  return packed;
}

const lastUsed = (lengths: Uint8Array, atLeast: number): number =>
  Math.max(atLeast, lengths.findLastIndex(length => length > 0) + 1);

/** About the logarithm to the base 2, in 1/16. Between the powers of two, it is a straight line */
function log2(value: number): number {
  const whole = 31 - Math.clz32(value);

  return (whole << 4) + ((value << 4) >> whole) - 16;
}

/** How many bits a literal takes, going by the next bytes alone: their entropy */
function guessLiteralCost(data: Uint8Array, from: number): number {
  const counts = new Uint32Array(256);
  let counted = 0;
  let run = 0;
  let last = -1;

  for (let i = from, end = Math.min(from + SAMPLE, data.length); i < end; i++) {
    const byte = data[i];

    run = byte === last ? run + 1 : 0;
    last = byte;

    if (run < SHORT_RUN) {
      counts[byte]++;
      counted++;
    }
  }

  if (counted === 0) {
    return USUAL_LITERAL;
  }

  const all = log2(counted);
  let bits = 0;

  for (const count of counts) {
    bits += count > 0 ? count * (all - log2(count)) : 0;
  }

  return Math.max(Math.floor(bits / counted) + SHARED, 1 << 4);
}

/**
 * How many bits literals and matches take. A match of five bytes can take more than five literals: in photos, a literal
 * has about three bits, and a match twenty.
 *
 * What they take is only known when the block is complete, so this is a guess, from two sides. The bytes that come next
 * say what literals take if there are few matches, as in photos. The codes of the block before say it if there are many,
 * as in scanned pages. With only one of them, the other kind of image gets up to 15 % larger.
 */
class Costs {
  private literal: number;
  private match = USUAL_MATCH;
  /** The longest match that saves nothing, however near it is */
  useless: number;

  constructor(private readonly data: Uint8Array) {
    this.literal = guessLiteralCost(data, 0);
    this.useless = this.findUseless();
  }

  private findUseless(): number {
    return Math.min(Math.floor(this.match / this.literal), FAIR_MATCH * 2);
  }

  /** How many bits a match saves, compared with literals */
  savingOf(length: number, distance: number): number {
    return length * this.literal - this.match - (DISTANCES.extra[DISTANCE_CODE[distance]] << 4);
  }

  /**
   * Get ready for the block that starts at `next`.
   *
   * @param literalCounts How often each symbol occurs in the block before
   * @param literalLengths And how long its code is
   */
  learn(
    next: number,
    literalCounts: Uint32Array,
    literalLengths: Uint8Array,
    distanceCounts: Uint32Array,
    distanceLengths: Uint8Array,
  ): void {
    let literals = 0;
    let literalBits = 0;
    let matches = 0;
    let matchBits = 0;

    for (let byte = 0; byte < 256; byte++) {
      literals += literalCounts[byte];
      literalBits += literalCounts[byte] * literalLengths[byte];
    }

    for (let code = 0; code < LENGTHS.base.length; code++) {
      const count = literalCounts[257 + code];

      matches += count;
      matchBits += count * (literalLengths[257 + code] + LENGTHS.extra[code]);
    }

    for (let code = 0; code < distanceCounts.length; code++) {
      matchBits += distanceCounts[code] * distanceLengths[code];
    }

    const learned = literals > ENOUGH ? Math.floor((literalBits * 16) / literals) : USUAL_LITERAL;

    this.literal = (guessLiteralCost(this.data, next) + learned) >> 1;
    this.match = matches > ENOUGH ? Math.floor((matchBits * 16) / matches) : USUAL_MATCH;
    this.useless = this.findUseless();
  }
}

class Deflater {
  private readonly writer: BitWriter;
  /** A literal, or length × 65536 + distance */
  private readonly tokens: Uint32Array;
  private tokenCount = 0;
  private literalCounts = new Uint32Array(286);
  private distanceCounts = new Uint32Array(30);
  /** Where the block starts in the data */
  private blockStart = 0;
  private readonly costs: Costs;

  constructor(
    private readonly data: Uint8Array,
    output: ByteBuffer,
  ) {
    this.writer = new BitWriter(output);
    this.tokens = new Uint32Array(Math.min(data.length, BLOCK_SIZE));
    this.costs = new Costs(data);
  }

  run(): void {
    const { data, costs } = this;
    const last = data.length - HASH_SIZE;
    // The latest place of each hash, and the one before each place. Both plus one
    // Most streams are small, and clearing large tables would take longer than compressing them
    const sizeBits = Math.min(32 - Math.clz32(data.length), WINDOW_BITS);
    const hashBits = Math.min(sizeBits + 2, HASH_BITS);
    const nearBits = Math.min(sizeBits + 2, NEAR_BITS);
    const head = new Int32Array(1 << hashBits);
    const previous = new Int32Array(1 << sizeBits);
    /** The latest place of each hash of three bytes, plus one */
    const near = new Int32Array(1 << nearBits);
    const mask = previous.length - 1;
    const maxChain = data.length > SMALL ? LARGE_CHAIN : SMALL_CHAIN;
    /** What `remember()` found in `near`, or -1 */
    let nearest = -1;

    const remember = (at: number): number => {
      const three = (data[at] << 8) | (data[at + 1] << 16) | (data[at + 2] << 24);
      const four = (three >>> 8) | (data[at + 3] << 24);
      const hash = Math.imul(four, 0x9e3779b1) >>> (32 - hashBits);
      const nearHash = Math.imul(three, 0x9e3779b1) >>> (32 - nearBits);
      const candidate = head[hash];

      nearest = near[nearHash] - 1;
      near[nearHash] = at + 1;
      previous[at & mask] = candidate;
      head[hash] = at + 1;

      return candidate - 1;
    };

    /** Look for a match that is longer and saves more than `other`, which can be 0. Gives 0 if there is none. */
    const findMatch = (at: number, candidate: number, other: number): number => {
      const longest = Math.min(MAX_MATCH, data.length - at);
      const first = Math.max(0, at - WINDOW);
      // The next one has to be longer than this, but it is not always that of the best
      let tried = other >>> 16;
      const chain = tried < FAIR_MATCH ? maxChain : maxChain >> 2;
      let bestSaving = 0;
      let best = 0;

      if (other !== 0) {
        bestSaving = costs.savingOf(tried, other & 0xffff);
      } else {
        if (
          nearest >= first &&
          data[nearest] === data[at] &&
          data[nearest + 1] === data[at + 1] &&
          data[nearest + 2] === data[at + 2]
        ) {
          bestSaving = Math.max(0, costs.savingOf(MIN_MATCH, at - nearest));
          best = bestSaving > 0 ? MIN_MATCH * 65536 + at - nearest : 0;
        }

        tried = Math.max(MIN_MATCH, costs.useless);
      }

      if (tried >= longest) {
        return best;
      }

      // What a longer match has at its end. All candidates are compared with it, which is most of the work
      let end = data[at + tried];
      let beforeEnd = data[at + tried - 1];

      for (let i = 0, place = candidate; i < chain && place >= first; i++) {
        // Most places are no better, and nearly all of those differ here
        if (data[place + tried] === end && data[place + tried - 1] === beforeEnd) {
          let length = 0;

          while (length < longest && data[place + length] === data[at + length]) {
            length++;
          }

          if (length > tried) {
            const saving = costs.savingOf(length, at - place);

            if (saving > bestSaving) {
              bestSaving = saving;
              best = length * 65536 + at - place;
            }

            if (length >= GOOD_MATCH || length === longest) {
              break;
            }

            // All other places are farther away, so with this length, they save no more
            tried = length;
            end = data[at + length];
            beforeEnd = data[at + length - 1];
          }
        }

        const next = previous[place & mask] - 1;

        // Overwritten by a later place
        if (next >= place) {
          break;
        }

        place = next;
      }

      return best;
    };

    let at = 0;
    let match = 0;

    while (at < data.length) {
      match ||= at <= last ? findMatch(at, remember(at), 0) : 0;

      if (match === 0) {
        this.add(data[at], at + 1);
        at++;
        continue;
      }

      const length = match >>> 16;

      // If a longer match starts at the next byte, that one is better
      if (length < LONG_MATCH && at + 1 <= last) {
        const better = findMatch(at + 1, remember(at + 1), match);

        if (better !== 0) {
          this.add(data[at], at + 1);
          at++;
          match = better;
          continue;
        }
      }

      this.add(match, at + length);

      const stop = Math.min(at + length, last + 1);
      // The next byte was looked at already, but not if the match is long
      let i = at + (length < LONG_MATCH ? 2 : 1);

      // What is in the middle of a long match is there once more, where the match leads to. But if the match repeats
      // itself, the last of these is the nearest one for what comes next
      const distance = match & 0xffff;
      const tail = distance < length ? Math.max(distance, EDGE) : EDGE;

      if (length > EDGE + tail) {
        for (const pause = at + EDGE; i < pause; i++) {
          remember(i);
        }

        i = at + length - tail;
      }

      for (; i < stop; i++) {
        remember(i);
      }

      at += length;
      match = 0;
    }

    this.flush(data.length, true);
    this.writer.align();
  }

  /** @param end Where the data behind this token starts */
  private add(token: number, end: number): void {
    this.tokens[this.tokenCount++] = token;

    if (token < 256) {
      this.literalCounts[token]++;
    } else {
      this.literalCounts[257 + LENGTH_CODE[token >>> 16]]++;
      this.distanceCounts[DISTANCE_CODE[token & 0xffff]]++;
    }

    if (
      this.tokenCount === BLOCK_SIZE ||
      (end - this.blockStart >= BLOCK_BYTES && this.tokenCount >= FAIR_SIZE)
    ) {
      this.flush(end, false);
    }
  }

  /** Write a block, in whichever of the three ways is shortest. */
  private flush(end: number, last: boolean): void {
    const { writer, literalCounts, distanceCounts } = this;

    literalCounts[END_OF_BLOCK] = 1;

    const literalLengths = codeLengths(literalCounts, MAX_BITS);
    const distanceLengths = codeLengths(distanceCounts, MAX_BITS);
    const literalsUsed = lastUsed(literalLengths, 257);
    const distancesUsed = lastUsed(distanceLengths, 1);
    const packed = [
      ...packLengths(literalLengths.subarray(0, literalsUsed)),
      ...packLengths(distanceLengths.subarray(0, distancesUsed)),
    ];
    const packedCounts = new Uint32Array(19);

    for (const [symbol] of packed) {
      packedCounts[symbol]++;
    }

    const packedLengths = codeLengths(packedCounts, 7);
    const packedUsed = Math.max(
      4,
      LENGTH_CODE_ORDER.findLastIndex(symbol => packedLengths[symbol] > 0) + 1,
    );

    const size = (literals: Uint8Array, distances: Uint8Array): number => {
      let bits = 0;

      for (let symbol = 0; symbol < literalCounts.length; symbol++) {
        const extra = symbol > 256 ? LENGTHS.extra[symbol - 257] : 0;

        bits += literalCounts[symbol] * (literals[symbol] + extra);
      }

      for (let symbol = 0; symbol < distanceCounts.length; symbol++) {
        bits += distanceCounts[symbol] * (distances[symbol] + DISTANCES.extra[symbol]);
      }

      return bits;
    };

    const fixed = size(FIXED_LENGTHS, FIXED_DISTANCE_LENGTHS);
    const dynamic =
      14 +
      packedUsed * 3 +
      packed.reduce((sum, [symbol, , bits]) => sum + packedLengths[symbol] + bits, 0) +
      size(literalLengths, distanceLengths);
    const stored = (end - this.blockStart) * 8 + 40;

    if (stored < Math.min(fixed, dynamic)) {
      this.store(this.data.subarray(this.blockStart, end), last);
    } else {
      writer.reserve(3 + Math.min(fixed, dynamic));
      writer.put(last ? 1 : 0, 1);

      if (fixed <= dynamic) {
        writer.put(1, 2);
        this.writeTokens(FIXED_LENGTHS, FIXED_DISTANCE_LENGTHS);
      } else {
        const packedCodes = codesOf(packedLengths);

        writer.put(2, 2);
        writer.put(literalsUsed - 257, 5);
        writer.put(distancesUsed - 1, 5);
        writer.put(packedUsed - 4, 4);

        for (const symbol of LENGTH_CODE_ORDER.slice(0, packedUsed)) {
          writer.put(packedLengths[symbol], 3);
        }

        for (const [symbol, extra, bits] of packed) {
          writer.put(packedCodes[symbol], packedLengths[symbol]);
          writer.put(extra, bits);
        }

        this.writeTokens(literalLengths, distanceLengths);
      }
    }

    if (!last) {
      this.costs.learn(end, literalCounts, literalLengths, distanceCounts, distanceLengths);
    }

    this.blockStart = end;
    this.tokenCount = 0;
    this.literalCounts = new Uint32Array(286);
    this.distanceCounts = new Uint32Array(30);
  }

  private store(data: Uint8Array, last: boolean): void {
    const { writer } = this;

    for (let start = 0; start === 0 || start < data.length; start += 0xffff) {
      const part = data.subarray(start, start + 0xffff);

      writer.reserve(48);
      writer.put(last && start + 0xffff >= data.length ? 1 : 0, 3);
      writer.align();
      writer.put(part.length, 16);
      writer.put(part.length ^ 0xffff, 16);
      writer.output.append(part);
    }
  }

  private writeTokens(literalLengths: Uint8Array, distanceLengths: Uint8Array): void {
    const { writer, tokens } = this;
    const literalCodes = codesOf(literalLengths);
    const distanceCodes = codesOf(distanceLengths);

    for (let i = 0; i < this.tokenCount; i++) {
      const token = tokens[i];

      if (token < 256) {
        writer.put(literalCodes[token], literalLengths[token]);
        continue;
      }

      const length = token >>> 16;
      const distance = token & 0xffff;
      const lengthCode = LENGTH_CODE[length];
      const distanceCode = DISTANCE_CODE[distance];

      writer.put(literalCodes[257 + lengthCode], literalLengths[257 + lengthCode]);
      writer.put(length - LENGTHS.base[lengthCode], LENGTHS.extra[lengthCode]);
      writer.put(distanceCodes[distanceCode], distanceLengths[distanceCode]);
      writer.put(distance - DISTANCES.base[distanceCode], DISTANCES.extra[distanceCode]);
    }

    writer.put(literalCodes[END_OF_BLOCK], literalLengths[END_OF_BLOCK]);
  }
}

/** Compress to zlib data. */
export function deflate(data: Uint8Array): Uint8Array {
  const output = new ByteBuffer(Math.max(64, data.length >> 1));

  output.append(Uint8Array.of(0x78, 0x9c));
  new Deflater(data, output).run();

  const checksum = adler32(data);

  output.append(Uint8Array.of(checksum >>> 24, checksum >>> 16, checksum >>> 8, checksum));

  return output.finish();
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;

  for (let i = 0; i < data.length;) {
    // The most bytes that cannot overflow 32 bits
    for (const end = Math.min(i + 5552, data.length); i < end; i++) {
      a += data[i];
      b += a;
    }

    a %= 65521;
    b %= 65521;
  }

  return ((b << 16) | a) >>> 0;
}
