/** Helpers for arrays of bytes. */

import { PdfError } from "./errors";

/**
 * A file from a caller as a plain array of bytes. Node.js reads files as `Buffer`, which is a
 * `Uint8Array` as well, but its `slice()` gives no copy: changes went into the file of the caller.
 *
 * Browsers do not take shared memory for a `Blob`, and TypeScript knows that. So this is copied.
 */
export function plainBytes(file: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  if (!(file instanceof Uint8Array) || !isOwn(file)) {
    needBytes(file);

    return new Uint8Array(file);
  }

  return file.constructor === Uint8Array
    ? file
    : new Uint8Array(file.buffer, file.byteOffset, file.length);
}

/** The same, for what goes on changing its bytes, or needs them as they are now. */
export const copyOfBytes = (file: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> =>
  plainBytes(file).slice();

/**
 * Make sure that these are bytes. `new Uint8Array()` takes everything, and gives no bytes for the name of a file, or
 * for a `Promise` that nobody has waited for. Then the file seemed to be damaged, or an attachment was empty.
 *
 * It goes by the name of the type, because what comes from another window is no instance of the types here.
 */
function needBytes(file: unknown): void {
  const [, type] = /^\[object (.+)\]$/.exec(Object.prototype.toString.call(file)) ?? [];

  if (!/^(?:Uint8Array|Uint8ClampedArray|ArrayBuffer|SharedArrayBuffer|Array)$/.test(type ?? "")) {
    const given =
      file === undefined || file === null
        ? String(file)
        : typeof file === "string"
          ? "a text, such as its name"
          : `of the type ${type}`;

    throw new PdfError(
      "invalid-use",
      `A file has to be its bytes, in a Uint8Array or an ArrayBuffer, and cannot be ${given}`,
    );
  }
}

const isOwn = (bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> =>
  bytes.buffer instanceof ArrayBuffer;

/** Collects bytes in a buffer that grows. */
export class ByteBuffer {
  private buffer: Uint8Array<ArrayBuffer>;
  length = 0;

  constructor(
    capacity = 1024,
    /** Growing beyond this throws `too-large` */
    private readonly limit = Infinity,
  ) {
    this.buffer = new Uint8Array(Math.min(capacity, limit));
  }

  /** The buffer, with room for more bytes behind `length`. Valid until the next call. */
  reserve(count: number): Uint8Array {
    const needed = this.length + count;

    if (needed > this.limit) {
      throw new PdfError("too-large", `A stream decodes to more than ${this.limit} bytes`);
    }

    if (needed > this.buffer.length) {
      const larger = new Uint8Array(
        Math.min(Math.max(needed, this.buffer.length * 2, 64), this.limit),
      );

      larger.set(this.buffer.subarray(0, this.length));
      this.buffer = larger;
    }

    return this.buffer;
  }

  push(byte: number): void {
    const buffer = this.length < this.buffer.length ? this.buffer : this.reserve(1);

    buffer[this.length++] = byte;
  }

  append(bytes: Uint8Array): void {
    this.reserve(bytes.length).set(bytes, this.length);
    this.length += bytes.length;
  }

  /** Append text that has only characters up to U+00FF. */
  text(text: string): void {
    const buffer = this.reserve(text.length);

    for (let i = 0; i < text.length; i++) {
      buffer[this.length++] = text.charCodeAt(i);
    }
  }

  /** The bytes so far. A copy, unless the buffer is nearly full. */
  finish(): Uint8Array<ArrayBuffer> {
    return this.length * 1.1 >= this.buffer.length
      ? this.buffer.subarray(0, this.length)
      : this.buffer.slice(0, this.length);
  }
}

/** Bytes of ASCII text. */
export const ascii = (text: string): Uint8Array =>
  Uint8Array.from(text, char => char.charCodeAt(0));

export const randomBytes = (length: number): Uint8Array =>
  crypto.getRandomValues(new Uint8Array(length));

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  if (a.buffer === b.buffer && a.byteOffset === b.byteOffset) {
    return true;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}

/** Where the pattern first occurs in `bytes[from..to]`, or -1. */
export function find(bytes: Uint8Array, pattern: Uint8Array, from = 0, to = bytes.length): number {
  const last = to - pattern.length;
  // Without this, a letter that is not there was looked for up to the end of the file each time
  const part = to < bytes.length ? bytes.subarray(0, Math.max(to, 0)) : bytes;

  for (let at = part.indexOf(pattern[0], from); at >= 0 && at <= last;) {
    if (matches(bytes, pattern, at)) {
      return at;
    }

    at = part.indexOf(pattern[0], at + 1);
  }

  return -1;
}

/** Where the pattern last occurs before `end`, or -1. */
export function findLast(bytes: Uint8Array, pattern: Uint8Array, end = bytes.length): number {
  let at = end - pattern.length;

  while (at >= 0) {
    at = bytes.lastIndexOf(pattern[0], at);

    if (at < 0 || matches(bytes, pattern, at)) {
      return at;
    }

    at--;
  }

  return -1;
}

function matches(bytes: Uint8Array, pattern: Uint8Array, at: number): boolean {
  for (let i = 1; i < pattern.length; i++) {
    if (bytes[at + i] !== pattern[i]) {
      return false;
    }
  }

  return true;
}
