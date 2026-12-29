/**
 * AES (FIPS 197) in CBC mode (NIST SP 800-38A, 6.2), for whole blocks of 16 bytes.
 *
 * A block is four numbers of 32 bits, one for each column. Tables do the steps SubBytes, ShiftRows
 * and MixColumns at once.
 */

const BLOCK = 16;

interface Direction {
  /** What each byte is replaced with */
  box: Uint8Array;
  /** The same, multiplied for its column. One table for each of the four rows */
  tables: Int32Array[];
}

interface Tables {
  encrypt: Direction;
  decrypt: Direction;
}

let tables: Tables | undefined;

/** Made when something needs them first, because most documents do not. */
function getTables(): Tables {
  if (tables) {
    return tables;
  }

  // In the numbers of AES, multiplying adds the logarithms (FIPS 197, 4.2). Their base is 3
  const powers = new Uint8Array(255);
  const logs = new Uint8Array(256);

  for (let i = 0, power = 1; i < 255; i++) {
    powers[i] = power;
    logs[power] = i;
    power ^= (power << 1) ^ (power & 0x80 ? 0x11b : 0);
  }

  const multiply = (a: number, b: number): number =>
    a === 0 || b === 0 ? 0 : powers[(logs[a] + logs[b]) % 255];
  const box = new Uint8Array(256);
  const inverseBox = new Uint8Array(256);

  for (let i = 0; i < 256; i++) {
    const inverse = i === 0 ? 0 : powers[(255 - logs[i]) % 255];
    const twice = inverse | (inverse << 8);

    // The byte, mixed with itself after turning it by 1 to 4 bits (5.1.1)
    box[i] = inverse ^ (twice >> 7) ^ (twice >> 6) ^ (twice >> 5) ^ (twice >> 4) ^ 0x63;
    inverseBox[box[i]] = i;
  }

  const direction = (box: Uint8Array, factors: number[]): Direction => ({
    box,
    tables: factors.map((_, row) =>
      Int32Array.from(box, byte =>
        factors.reduce((word, _, i) => (word << 8) | multiply(byte, factors[(i - row + 4) % 4]), 0),
      ),
    ),
  });

  // The factors of MixColumns and InvMixColumns (5.1.3 and 5.3.3)
  tables = {
    encrypt: direction(box, [2, 1, 1, 3]),
    decrypt: direction(inverseBox, [14, 9, 13, 11]),
  };

  return tables;
}

/** Replace each byte, the first one of the first word, the second one of the second word, and so on. */
const replace = (box: Uint8Array, a: number, b: number, c: number, d: number): number =>
  (box[a >>> 24] << 24) |
  (box[(b >>> 16) & 0xff] << 16) |
  (box[(c >>> 8) & 0xff] << 8) |
  box[d & 0xff];

const lookUp = ([a, b, c, d]: Int32Array[], word: number): number =>
  a[word >>> 24] ^ b[(word >>> 16) & 0xff] ^ c[(word >>> 8) & 0xff] ^ d[word & 0xff];

/** Four numbers for each round, and four more (5.2). */
function expandKey(key: Uint8Array): Int32Array {
  const { box } = getTables().encrypt;
  const size = key.length / 4;
  const words = new Int32Array((size + 7) * 4);
  const view = new DataView(key.buffer, key.byteOffset, key.length);
  const replaceAll = (word: number): number => replace(box, word, word, word, word);

  for (let i = 0, constant = 1; i < words.length; i++) {
    let word = i < size ? view.getInt32(i * 4) : words[i - 1];

    if (i >= size) {
      if (i % size === 0) {
        word = replaceAll((word << 8) | (word >>> 24)) ^ (constant << 24);
        constant = (constant << 1) ^ (constant & 0x80 ? 0x11b : 0);
      } else if (size > 6 && i % size === 4) {
        word = replaceAll(word);
      }

      word ^= words[i - size];
    }

    words[i] = word;
  }

  return words;
}

/**
 * The keys for decrypting (5.3.5), with the last round first.
 *
 * Decrypting shifts the rows the other way. That is the same as encrypting with the second and the
 * fourth column swapped, so `mixBlock` can do both if the keys and the data have them swapped.
 */
function invertKeys(keys: Int32Array): Int32Array {
  const { encrypt, decrypt } = getTables();
  const last = keys.length - 4;

  return keys.map((_, i) => {
    const word = keys[last - (i & ~3) + (-i & 3)];

    if (i < 4 || i >= last) {
      return word;
    }

    // The tables replace each byte first, which this undoes
    return lookUp(decrypt.tables, replace(encrypt.box, word, word, word, word));
  });
}

/** Encrypt or decrypt one block in place. */
function mixBlock(block: Int32Array, keys: Int32Array, { box, tables }: Direction): void {
  const [first, second, third, fourth] = tables;
  const last = keys.length - 4;
  let a = block[0] ^ keys[0];
  let b = block[1] ^ keys[1];
  let c = block[2] ^ keys[2];
  let d = block[3] ^ keys[3];

  // Written out, because Bun and Safari take 1.6 times as long with a function for each line
  for (let i = 4; i < last; i += 4) {
    const nextA =
      first[a >>> 24] ^
      second[(b >>> 16) & 0xff] ^
      third[(c >>> 8) & 0xff] ^
      fourth[d & 0xff] ^
      keys[i];
    const nextB =
      first[b >>> 24] ^
      second[(c >>> 16) & 0xff] ^
      third[(d >>> 8) & 0xff] ^
      fourth[a & 0xff] ^
      keys[i + 1];
    const nextC =
      first[c >>> 24] ^
      second[(d >>> 16) & 0xff] ^
      third[(a >>> 8) & 0xff] ^
      fourth[b & 0xff] ^
      keys[i + 2];

    d =
      first[d >>> 24] ^
      second[(a >>> 16) & 0xff] ^
      third[(b >>> 8) & 0xff] ^
      fourth[c & 0xff] ^
      keys[i + 3];
    a = nextA;
    b = nextB;
    c = nextC;
  }

  // The last round has no MixColumns
  block[0] = keys[last] ^ replace(box, a, b, c, d);
  block[1] = keys[last + 1] ^ replace(box, b, c, d, a);
  block[2] = keys[last + 2] ^ replace(box, c, d, a, b);
  block[3] = keys[last + 3] ^ replace(box, d, a, b, c);
}

const viewOf = ({ buffer, byteOffset, length }: Uint8Array): DataView =>
  new DataView(buffer, byteOffset, length);

/** The length of the data has to be a multiple of 16. */
export function encryptCbc(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const { encrypt } = getTables();
  const keys = expandKey(key);
  const result = new Uint8Array(data.length);
  const from = viewOf(data);
  const to = viewOf(result);
  const start = viewOf(iv);
  const block = Int32Array.from({ length: 4 }, (_, i) => start.getInt32(i * 4));

  for (let at = 0; at < data.length; at += BLOCK) {
    // Each block is mixed with the encrypted one before it
    for (let i = 0; i < 4; i++) {
      block[i] ^= from.getInt32(at + i * 4);
    }

    mixBlock(block, keys, encrypt);

    for (let i = 0; i < 4; i++) {
      to.setInt32(at + i * 4, block[i]);
    }
  }

  return result;
}

/** The length of the data has to be a multiple of 16. The padding stays there. */
export function decryptCbc(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const { decrypt } = getTables();
  const keys = invertKeys(expandKey(key));
  const result = new Uint8Array(data.length);
  const from = viewOf(data);
  const to = viewOf(result);
  const start = viewOf(iv);
  const block = new Int32Array(4);

  for (let at = 0; at < data.length; at += BLOCK) {
    // With the second and the fourth column swapped, see `invertKeys`
    for (let i = 0; i < 4; i++) {
      block[-i & 3] = from.getInt32(at + i * 4);
    }

    mixBlock(block, keys, decrypt);

    for (let i = 0; i < 4; i++) {
      const before = at === 0 ? start.getInt32(i * 4) : from.getInt32(at - BLOCK + i * 4);

      to.setInt32(at + i * 4, block[-i & 3] ^ before);
    }
  }

  return result;
}
