/** Numbers as fonts have them, with the highest byte first. */

import { damaged } from "./errors";

/** Reads one after another. */
export class ByteReader {
  private readonly view: DataView;

  constructor(
    private readonly data: Uint8Array,
    private at = 0,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.length);
  }

  /** Where the next ones are */
  private skip(count: number): number {
    const start = this.at;

    if (start + count > this.data.length) {
      throw damaged("ends too early");
    }

    this.at += count;

    return start;
  }

  u8(): number {
    return this.data[this.skip(1)];
  }

  u16(): number {
    return this.view.getUint16(this.skip(2));
  }

  i16(): number {
    return this.view.getInt16(this.skip(2));
  }

  u32(): number {
    return this.view.getUint32(this.skip(4));
  }

  bytes(count: number): Uint8Array {
    const start = this.skip(count);

    return this.data.subarray(start, start + count);
  }

  /** The part of the data with this many bytes, to read it apart from the rest */
  part(count: number): ByteReader {
    return new ByteReader(this.bytes(count));
  }

  text(length: number): string {
    return String.fromCharCode(...this.bytes(length));
  }

  /** Up to 32 bits, in as few bytes as it needs (`UIntBase128`) */
  long(): number {
    let value = 0;

    for (let i = 0; i < 5; i++) {
      const byte = this.u8();

      value = value * 128 + (byte & 0x7f);

      if (byte < 0x80) {
        return value;
      }
    }

    throw damaged();
  }

  /** Up to 16 bits, in as few bytes as it needs (`255UInt16`) */
  short(): number {
    const code = this.u8();

    if (code === 253) {
      return this.u16();
    }

    return code < 253 ? code : this.u8() + (code === 255 ? 253 : 506);
  }
}

/** Writes one after another, where the caller has made enough room. */
export class ByteWriter {
  readonly data: Uint8Array<ArrayBuffer>;
  length = 0;
  private readonly view: DataView;

  constructor(room: ArrayBuffer) {
    this.data = new Uint8Array(room);
    this.view = new DataView(room);
  }

  u8(value: number): void {
    this.data[this.length++] = value;
  }

  u16(value: number): void {
    this.view.setUint16(this.length, value);
    this.length += 2;
  }

  u32(value: number): void {
    this.view.setUint32(this.length, value);
    this.length += 4;
  }

  bytes(value: Uint8Array): void {
    this.data.set(value, this.length);
    this.length += value.length;
  }

  /** Fill up with zeros, so that the length can be divided by this */
  align(size: number): void {
    this.length = Math.ceil(this.length / size) * size;
  }
}
