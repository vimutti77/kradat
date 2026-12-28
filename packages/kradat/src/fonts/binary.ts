/** Big-endian numbers, as font files have them. */

/** Reads numbers. Everything behind the end is 0, so damaged fonts need no special care. */
export class Binary {
  private readonly view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length(): number {
    return this.bytes.length;
  }

  u8(at: number): number {
    return this.bytes[at] ?? 0;
  }

  i8(at: number): number {
    return (this.u8(at) << 24) >> 24;
  }

  u16(at: number): number {
    return at >= 0 && at + 2 <= this.length ? this.view.getUint16(at) : 0;
  }

  i16(at: number): number {
    return (this.u16(at) << 16) >> 16;
  }

  u32(at: number): number {
    return at >= 0 && at + 4 <= this.length ? this.view.getUint32(at) : 0;
  }

  i32(at: number): number {
    return this.u32(at) | 0;
  }

  /** A number of 1 to 4 bytes */
  uint(at: number, size: number): number {
    let value = 0;

    for (let i = 0; i < size; i++) {
      value = value * 256 + this.u8(at + i);
    }

    return value;
  }

  /** 16 bits before and after the point */
  fixed(at: number): number {
    return this.i32(at) / 0x10000;
  }

  text(at: number, length: number): string {
    return String.fromCharCode(...this.bytes.subarray(at, at + length));
  }

  /** A part of the bytes. Shorter than asked for if they end before. */
  part(at: number, length = Infinity): Binary {
    return new Binary(this.bytes.subarray(at, Math.min(at + length, this.length)));
  }
}

export const u16 = (value: number): [number, number] => [(value >> 8) & 0xff, value & 0xff];

export const u32 = (value: number): [number, number, number, number] => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];
