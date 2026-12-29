/** Hashes: MD5 (RFC 1321), SHA-1 and SHA-2 (FIPS 180-4). */

/** Mixes the block that starts at `at` into the state. */
type MixBlock = (view: DataView, at: number) => void;

/** Give the data in blocks. The last one ends with the length (RFC 1321, 3.1; FIPS 180-4, 5.1). */
function eachBlock(data: Uint8Array, size: 64 | 128, isLittle: boolean, mix: MixBlock): void {
  const rest = data.length % size;
  const whole = data.length - rest;
  const view = new DataView(data.buffer, data.byteOffset, data.length);

  for (let at = 0; at < whole; at += size) {
    mix(view, at);
  }

  // A bit that is set, and the length in 8 bytes, or in 16 for the larger blocks
  const end = new Uint8Array(rest + 1 + size / 8 > size ? size * 2 : size);
  const endView = new DataView(end.buffer);
  const bits = data.length * 8;

  end.set(data.subarray(whole));
  end[rest] = 0x80;
  endView.setUint32(end.length - (isLittle ? 8 : 4), bits, isLittle);
  endView.setUint32(end.length - (isLittle ? 4 : 8), bits / 2 ** 32, isLittle);

  for (let at = 0; at < end.length; at += size) {
    mix(endView, at);
  }
}

function toBytes(state: Int32Array, length: number, isLittle = false): Uint8Array {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);

  for (let i = 0; i < length / 4; i++) {
    view.setInt32(i * 4, state[i], isLittle);
  }

  return bytes;
}

const MD5_SHIFTS = Int32Array.from(
  [
    [7, 12, 17, 22],
    [5, 9, 14, 20],
    [4, 11, 16, 23],
    [6, 10, 15, 21],
  ].flatMap(shifts => [shifts, shifts, shifts, shifts].flat()),
);

/** None is so near to a whole number that the last digits of a sine would matter */
const MD5_SINES = Int32Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32),
);

export function md5(data: Uint8Array): Uint8Array {
  const state = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
  const words = new Int32Array(16);

  eachBlock(data, 64, true, (view, at) => {
    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];

    for (let i = 0; i < 16; i++) {
      words[i] = view.getInt32(at + i * 4, true);
    }

    for (let i = 0; i < 64; i++) {
      let mixed: number;
      let word: number;

      if (i < 16) {
        mixed = (b & c) | (~b & d);
        word = i;
      } else if (i < 32) {
        mixed = (d & b) | (~d & c);
        word = i * 5 + 1;
      } else if (i < 48) {
        mixed = b ^ c ^ d;
        word = i * 3 + 5;
      } else {
        mixed = c ^ (b | ~d);
        word = i * 7;
      }

      const sum = (a + mixed + MD5_SINES[i] + words[word & 15]) | 0;
      const shift = MD5_SHIFTS[i];

      a = d;
      d = c;
      c = b;
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
  });

  return toBytes(state, 16, true);
}

export function sha1(data: Uint8Array): Uint8Array {
  const state = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0);
  const words = new Int32Array(80);

  eachBlock(data, 64, false, (view, at) => {
    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];

    for (let i = 0; i < 16; i++) {
      words[i] = view.getInt32(at + i * 4);
    }

    for (let i = 16; i < 80; i++) {
      const word = words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16];

      words[i] = (word << 1) | (word >>> 31);
    }

    for (let i = 0; i < 80; i++) {
      let mixed: number;

      if (i < 20) {
        mixed = (((b & c) | (~b & d)) + 0x5a827999) | 0;
      } else if (i < 40) {
        mixed = ((b ^ c ^ d) + 0x6ed9eba1) | 0;
      } else if (i < 60) {
        mixed = (((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc) | 0;
      } else {
        mixed = ((b ^ c ^ d) + 0xca62c1d6) | 0;
      }

      const sum = (((a << 5) | (a >>> 27)) + mixed + e + words[i]) | 0;

      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = sum;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
  });

  return toBytes(state, 20);
}

/** The first 64 bits of a root behind the point, for all numbers of SHA-2 (FIPS 180-4, 4.2 and 5.3) */
function rootBits(value: number, degree: 2n | 3n): bigint {
  const power = BigInt(value) << (64n * degree);
  let root = BigInt(value) << 64n;

  // Newton's method, which comes nearer from above until it is there
  for (;;) {
    const next = ((degree - 1n) * root + power / root ** (degree - 1n)) / degree;

    if (next >= root) {
      return BigInt.asUintN(64, root);
    }

    root = next;
  }
}

/** Numbers of 64 bits as pairs of 32 bits, the higher ones first. SHA-256 needs only these. */
const toPairs = (values: bigint[]): Int32Array =>
  Int32Array.from(values.flatMap(value => [Number(value >> 32n), Number(value & 0xffffffffn)]));

interface Sha2Numbers {
  /** What each round adds */
  rounds: Int32Array;
  /** What the state is before the first block */
  start256: Int32Array;
  start512: Int32Array;
  start384: Int32Array;
}

let sha2Numbers: Sha2Numbers | undefined;

/** Made when something needs them first, because most documents do not. */
function numbersOfSha2(): Sha2Numbers {
  if (!sha2Numbers) {
    const primes: number[] = [];

    for (let number = 2; primes.length < 80; number++) {
      if (primes.every(prime => number % prime !== 0)) {
        primes.push(number);
      }
    }

    const roots = primes.slice(0, 16).map(prime => rootBits(prime, 2n));

    sha2Numbers = {
      rounds: toPairs(primes.map(prime => rootBits(prime, 3n))),
      // Only the higher halves of the same numbers
      start256: toPairs(roots.slice(0, 8)).filter((_, i) => i % 2 === 0),
      start512: toPairs(roots.slice(0, 8)),
      start384: toPairs(roots.slice(8)),
    };
  }

  return sha2Numbers;
}

export function sha256(data: Uint8Array): Uint8Array {
  const { rounds, start256 } = numbersOfSha2();
  const state = start256.slice();
  const words = new Int32Array(64);

  eachBlock(data, 64, false, (view, at) => {
    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];

    for (let i = 0; i < 16; i++) {
      words[i] = view.getInt32(at + i * 4);
    }

    for (let i = 16; i < 64; i++) {
      const x = words[i - 15];
      const y = words[i - 2];
      const mixedX = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const mixedY = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);

      words[i] = mixedY + words[i - 7] + mixedX + words[i - 16];
    }

    for (let i = 0; i < 64; i++) {
      const mixedE = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const mixedA = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const first = (h + mixedE + ((e & f) ^ (~e & g)) + rounds[i * 2] + words[i]) | 0;
      const second = (mixedA + ((a & b) ^ (a & c) ^ (b & c))) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + first) | 0;
      d = c;
      c = b;
      b = a;
      a = (first + second) | 0;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
    state[5] += f;
    state[6] += g;
    state[7] += h;
  });

  return toBytes(state, 32);
}

/** SHA-512, and SHA-384, which starts with other numbers and gives only a part of the result. */
function hash512(data: Uint8Array, start: Int32Array, length: number): Uint8Array {
  const { rounds } = numbersOfSha2();
  const state = start.slice();
  // JavaScript has no fast numbers of 64 bits. So each is a pair here, the higher bits first
  const words = new Int32Array(160);

  eachBlock(data, 128, false, (view, at) => {
    let a = state[0];
    let aLow = state[1];
    let b = state[2];
    let bLow = state[3];
    let c = state[4];
    let cLow = state[5];
    let d = state[6];
    let dLow = state[7];
    let e = state[8];
    let eLow = state[9];
    let f = state[10];
    let fLow = state[11];
    let g = state[12];
    let gLow = state[13];
    let h = state[14];
    let hLow = state[15];

    for (let i = 0; i < 32; i++) {
      words[i] = view.getInt32(at + i * 4);
    }

    for (let i = 32; i < 160; i += 2) {
      const x = words[i - 30];
      const xLow = words[i - 29];
      const y = words[i - 4];
      const yLow = words[i - 3];
      const mixedX = ((x >>> 1) | (xLow << 31)) ^ ((x >>> 8) | (xLow << 24)) ^ (x >>> 7);
      const mixedXLow =
        ((xLow >>> 1) | (x << 31)) ^ ((xLow >>> 8) | (x << 24)) ^ ((xLow >>> 7) | (x << 25));
      const mixedY = ((y >>> 19) | (yLow << 13)) ^ ((yLow >>> 29) | (y << 3)) ^ (y >>> 6);
      const mixedYLow =
        ((yLow >>> 19) | (y << 13)) ^ ((y >>> 29) | (yLow << 3)) ^ ((yLow >>> 6) | (y << 26));
      const low =
        (mixedXLow >>> 0) + (mixedYLow >>> 0) + (words[i - 13] >>> 0) + (words[i - 31] >>> 0);

      words[i] = mixedX + mixedY + words[i - 14] + words[i - 32] + ((low / 2 ** 32) | 0);
      words[i + 1] = low;
    }

    for (let i = 0; i < 160; i += 2) {
      const mixedE =
        ((e >>> 14) | (eLow << 18)) ^ ((e >>> 18) | (eLow << 14)) ^ ((eLow >>> 9) | (e << 23));
      const mixedELow =
        ((eLow >>> 14) | (e << 18)) ^ ((eLow >>> 18) | (e << 14)) ^ ((e >>> 9) | (eLow << 23));
      const mixedA =
        ((a >>> 28) | (aLow << 4)) ^ ((aLow >>> 2) | (a << 30)) ^ ((aLow >>> 7) | (a << 25));
      const mixedALow =
        ((aLow >>> 28) | (a << 4)) ^ ((a >>> 2) | (aLow << 30)) ^ ((a >>> 7) | (aLow << 25));
      const firstLow =
        (hLow >>> 0) +
        (mixedELow >>> 0) +
        (((eLow & fLow) ^ (~eLow & gLow)) >>> 0) +
        (rounds[i + 1] >>> 0) +
        (words[i + 1] >>> 0);
      const first =
        (h + mixedE + ((e & f) ^ (~e & g)) + rounds[i] + words[i] + ((firstLow / 2 ** 32) | 0)) | 0;
      const secondLow = (mixedALow >>> 0) + (((aLow & bLow) ^ (aLow & cLow) ^ (bLow & cLow)) >>> 0);
      const second = (mixedA + ((a & b) ^ (a & c) ^ (b & c)) + ((secondLow / 2 ** 32) | 0)) | 0;

      h = g;
      hLow = gLow;
      g = f;
      gLow = fLow;
      f = e;
      fLow = eLow;

      const nextE = (dLow >>> 0) + (firstLow >>> 0);

      e = (d + first + ((nextE / 2 ** 32) | 0)) | 0;
      eLow = nextE | 0;
      d = c;
      dLow = cLow;
      c = b;
      cLow = bLow;
      b = a;
      bLow = aLow;

      const nextA = (firstLow >>> 0) + (secondLow >>> 0);

      a = (first + second + ((nextA / 2 ** 32) | 0)) | 0;
      aLow = nextA | 0;
    }

    const last = [a, aLow, b, bLow, c, cLow, d, dLow, e, eLow, f, fLow, g, gLow, h, hLow];

    for (let i = 0; i < 16; i += 2) {
      const low = (state[i + 1] >>> 0) + (last[i + 1] >>> 0);

      state[i] += last[i] + ((low / 2 ** 32) | 0);
      state[i + 1] = low;
    }
  });

  return toBytes(state, length);
}

export const sha384 = (data: Uint8Array): Uint8Array => hash512(data, numbersOfSha2().start384, 48);

export const sha512 = (data: Uint8Array): Uint8Array => hash512(data, numbersOfSha2().start512, 64);
