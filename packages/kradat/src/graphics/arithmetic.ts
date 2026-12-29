/** The arithmetic decoder of JBIG2 (ITU-T T.88, annexes A and E). JPEG 2000 has the same one. */

/** For each state: how likely the rarer bit is, and which state is next after the usual and the rare one */
const STATES = [
  ...[0x5601, 1, 1, 0x3401, 2, 6, 0x1801, 3, 9, 0x0ac1, 4, 12, 0x0521, 5, 29, 0x0221, 38, 33],
  ...[0x5601, 7, 6, 0x5401, 8, 14, 0x4801, 9, 14, 0x3801, 10, 14, 0x3001, 11, 17, 0x2401, 12, 18],
  ...[0x1c01, 13, 20, 0x1601, 29, 21, 0x5601, 15, 14, 0x5401, 16, 14, 0x5101, 17, 15],
  ...[0x4801, 18, 16, 0x3801, 19, 17, 0x3401, 20, 18, 0x3001, 21, 19, 0x2801, 22, 19],
  ...[0x2401, 23, 20, 0x2201, 24, 21, 0x1c01, 25, 22, 0x1801, 26, 23, 0x1601, 27, 24],
  ...[0x1401, 28, 25, 0x1201, 29, 26, 0x1101, 30, 27, 0x0ac1, 31, 28, 0x09c1, 32, 29],
  ...[0x08a1, 33, 30, 0x0521, 34, 31, 0x0441, 35, 32, 0x02a1, 36, 33, 0x0221, 37, 34],
  ...[0x0141, 38, 35, 0x0111, 39, 36, 0x0085, 40, 37, 0x0049, 41, 38, 0x0025, 42, 39],
  ...[0x0015, 43, 40, 0x0009, 44, 41, 0x0005, 45, 42, 0x0001, 45, 43, 0x5601, 46, 46],
];
/** In these states, the rare bit becomes the usual one after it was seen */
const SWITCHES = new Set([0, 6, 14]);

// With the usual bit as the lowest one of a state, so that a byte has all about a context
const SHARES = new Uint16Array(94);
const AFTER_USUAL = new Uint8Array(94);
const AFTER_RARE = new Uint8Array(94);

for (let entry = 0; entry < 94; entry++) {
  const [state, usual] = [entry >> 1, entry & 1];

  SHARES[entry] = STATES[state * 3];
  AFTER_USUAL[entry] = STATES[state * 3 + 1] * 2 + usual;
  AFTER_RARE[entry] = STATES[state * 3 + 2] * 2 + (SWITCHES.has(state) ? 1 - usual : usual);
}

/** How numbers begin: how many bits follow, and what to add to them */
const NUMBERS = [
  [2, 0],
  [4, 4],
  [6, 20],
  [8, 84],
  [12, 340],
  [32, 4436],
] as const;

export class ArithmeticDecoder {
  /** The part of the data that is looked at. The upper 16 bits are compared with `size` */
  private code: number;
  private size = 0x8000;
  /** How many bits of `code` are left until it needs the next byte */
  private left = 0;
  private at: number;

  /** Behind the end, there is only what an encoder leaves out there */
  constructor(
    private readonly data: Uint8Array,
    start = 0,
    private readonly end = data.length,
  ) {
    this.at = start;
    this.code = this.byte(start) << 16;
    this.nextByte();
    this.code <<= 7;
    this.left -= 7;
  }

  private byte(at: number): number {
    return at < this.end ? this.data[at] : 0xff;
  }

  private nextByte(): void {
    const next = this.byte(this.at + 1);

    if (this.byte(this.at) !== 0xff) {
      this.at++;
      this.code += next << 8;
      this.left = 8;
    } else if (next > 0x8f) {
      // A mark, which is the end of the data
      this.code += 0xff00;
      this.left = 8;
    } else {
      this.at++;
      this.code += next << 9;
      this.left = 7;
    }
  }

  /** @param contexts What is known about each context. They begin with 0 */
  bit(contexts: Uint8Array, context: number): number {
    const state = contexts[context];
    const share = SHARES[state];
    let bit = state & 1;

    this.size -= share;

    if (this.code >>> 16 < share) {
      // It is the other way round if the rare bit has the larger part
      if (this.size < share) {
        contexts[context] = AFTER_USUAL[state];
      } else {
        bit ^= 1;
        contexts[context] = AFTER_RARE[state];
      }

      this.size = share;
    } else {
      this.code -= share << 16;

      if (this.size & 0x8000) {
        return bit;
      }

      if (this.size < share) {
        bit ^= 1;
        contexts[context] = AFTER_RARE[state];
      } else {
        contexts[context] = AFTER_USUAL[state];
      }
    }

    do {
      if (this.left === 0) {
        this.nextByte();
      }

      this.size <<= 1;
      this.code <<= 1;
      this.left--;
    } while (!(this.size & 0x8000));

    return bit;
  }

  /**
   * A whole number, or undefined for the mark that ends a list.
   *
   * @param contexts 512 of them for each kind of number
   */
  number(contexts: Uint8Array): number | undefined {
    let before = 1;
    const next = (): number => {
      const bit = this.bit(contexts, before);

      before = before < 256 ? (before << 1) | bit : (((before << 1) | bit) & 511) | 256;

      return bit;
    };
    const isNegative = next();
    let kind = 0;

    while (kind < 5 && next()) {
      kind++;
    }

    const [size, first] = NUMBERS[kind];
    let value = 0;

    for (let i = 0; i < size; i++) {
      value = value * 2 + next();
    }

    value += first;

    return isNegative ? (value === 0 ? undefined : -value) : value;
  }

  /** A number with a fixed count of bits. @param contexts Two to the power of `size` */
  fixed(contexts: Uint8Array, size: number): number {
    let value = 1;

    for (let i = 0; i < size; i++) {
      value = (value << 1) | this.bit(contexts, value);
    }

    return value - (1 << size);
  }
}
