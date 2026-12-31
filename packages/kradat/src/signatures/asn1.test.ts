import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { PdfError } from "../syntax/errors";
import {
  Asn1,
  concat,
  encode,
  integer,
  octetString,
  oid,
  sequence,
  setOf,
  Tag,
  tagged,
} from "./asn1";

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

describe("writing ASN.1", () => {
  it("uses the shortest lengths", () => {
    expect(encode(4, new Uint8Array(127)).subarray(0, 2)).toEqual(bytes(4, 127));
    expect(encode(4, new Uint8Array(128)).subarray(0, 3)).toEqual(bytes(4, 0x81, 128));
    expect(encode(4, new Uint8Array(300)).subarray(0, 4)).toEqual(bytes(4, 0x82, 1, 44));
  });

  it("keeps numbers from being negative, and as short as they can be", () => {
    expect(integer(0)).toEqual(bytes(2, 1, 0));
    expect(integer(127)).toEqual(bytes(2, 1, 127));
    expect(integer(128)).toEqual(bytes(2, 2, 0, 128));
    expect(integer(bytes(0, 0, 0x80, 1))).toEqual(bytes(2, 3, 0, 0x80, 1));
    expect(integer(bytes(0, 0))).toEqual(bytes(2, 1, 0));
  });

  it("puts sets in order", () => {
    const [a, b, c] = [octetString(bytes(1, 2)), octetString(bytes(1, 3)), integer(9)];

    expect(setOf(b, a, c)).toEqual(encode(Tag.set, c, a, b));
  });

  it("writes and reads object identifiers", () => {
    for (const id of ["1.2.840.113549.1.7.2", "2.16.840.1.101.3.4.2.1", "2.999.1", "0.9.2342"]) {
      expect(Asn1.read(oid(id)).oid).toBe(id);
    }

    expect(oid("1.2.840.113549")).toEqual(bytes(6, 6, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d));
  });
});

describe("reading ASN.1", () => {
  it("reads values that do not say their length", () => {
    // Old programs write files with keys like this, with the data in several parts
    const open = bytes(
      ...[0x30, 0x80, 0x24, 0x80, 4, 2, 0, 0, 4, 1, 7, 0, 0],
      ...[0x31, 0, 2, 1, 5, 0, 0, 99],
    );
    const value = Asn1.read(open);

    expect(value.bytes).toHaveLength(open.length - 1);
    expect(value.items).toHaveLength(3);
    expect(value.at(0).octets).toEqual(bytes(0, 0, 7));
    expect(value.at(2).integer).toBe(5);
  });

  // It was a RangeError for whoever checked the signature
  it("reads data in parts of parts, however many a damaged file has", () => {
    const heads: Uint8Array[] = [bytes(4, 1, 7)];
    let size = 3;

    for (let i = 0; i < 30_000; i++) {
      const head = bytes(0x24, 0x83, size >> 16, (size >> 8) & 0xff, size & 0xff);

      heads.push(head);
      size += head.length;
    }

    expect(Asn1.read(concat(heads.reverse())).octets).toEqual(bytes(7));
  });

  it("finds values by their number", () => {
    const value = Asn1.read(sequence(integer(1), tagged(0, integer(2)), encode(0x81, bytes(3))));

    expect(value.tagged(0)?.at(0).integer).toBe(2);
    expect(value.tagged(1)?.octets).toEqual(bytes(3));
    expect(value.tagged(2)).toBeUndefined();
  });

  it("reads texts and dates", () => {
    const text = (tag: number, ...content: number[]): string =>
      Asn1.read(encode(tag, bytes(...content))).text;
    const date = (tag: number, content: string): string =>
      Asn1.read(encode(tag, bytesOf(content))).date.toISOString();

    expect(text(Tag.utf8String, 0xe0, 0xb8, 0x81)).toBe("ก");
    expect(text(Tag.bmpString, 0x0e, 0x01)).toBe("ก");
    expect(text(0x14, 0xe9)).toBe("é");
    expect(date(Tag.utcTime, "491231235959Z")).toBe("2049-12-31T23:59:59.000Z");
    expect(date(Tag.utcTime, "500101000000Z")).toBe("1950-01-01T00:00:00.000Z");
    expect(date(Tag.generalizedTime, "21261228131728.5Z")).toBe("2126-12-28T13:17:28.500Z");
  });

  it("refuses what is damaged", () => {
    // So deep that there would be no room for all the calls
    const nested = new Uint8Array(400_000).map((_, i) => (i % 2 === 0 ? 0x30 : 0x80));
    const reads: Array<() => unknown> = [
      () => Asn1.read(new Uint8Array(0)),
      () => Asn1.read(bytes(0x30)),
      () => Asn1.read(bytes(0x30, 5, 1)),
      () => Asn1.read(bytes(0x30, 0x84, 1)),
      () => Asn1.read(bytes(0x30, 0x80, 2, 1, 1)),
      () => Asn1.read(bytes(0x3f, 0xff, 0xff)),
      () => Asn1.read(nested),
      () => Asn1.read(sequence()).at(0),
      () => Asn1.read(sequence()).integer,
      () => Asn1.read(sequence()).oid,
      () => Asn1.read(encode(Tag.utcTime, bytesOf("yesterday"))).date,
    ];

    for (const read of reads) {
      let code = "";

      try {
        read();
      } catch (error) {
        ({ code } = error as PdfError);
      }

      expect(code).toBe("invalid-file");
    }
  });
});
