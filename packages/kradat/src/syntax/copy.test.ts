import { describe, expect, it } from "bun:test";

import { ObjectCopier, SharedObjects } from "./copy";
import { ObjectStore } from "./store";
import { PdfDict, PdfName, PdfRef, PdfStream, type PdfValue } from "./values";

describe("ObjectCopier", () => {
  it("shares only what is for drawing", () => {
    const [from, to] = [ObjectStore.create(), ObjectStore.create()];
    const copier = new ObjectCopier(from, to);
    const add = (entries: Record<string, PdfValue>) => from.add(new PdfDict(entries));
    const font = () => add({ Type: PdfName.of("Font"), BaseFont: PdfName.of("Sans") });
    const content = (entries: Record<string, PdfValue>) =>
      from.add(new PdfStream(new PdfDict(entries), new Uint8Array(1)));
    const [Form, Resources] = [PdfName.of("Form"), new PdfDict()];
    const isShared = (make: () => PdfRef) => copier.copy(make()) === copier.copy(make());

    expect(isShared(font)).toBe(true);
    expect(isShared(() => content({ Subtype: Form, Resources }))).toBe(true);
    expect(
      isShared(() => content({ PatternType: 1, Type: PdfName.of("Pattern"), Resources })),
    ).toBe(true);
    // They use what the page has, which can be another font with the same name
    expect(isShared(() => content({ Subtype: Form }))).toBe(false);
    expect(isShared(() => content({ PatternType: 1, Type: PdfName.of("Pattern") }))).toBe(false);
    expect(isShared(() => add({ Type: PdfName.of("Page") }))).toBe(false);
    // Comments do not have to say what they are
    expect(isShared(() => add({ Subtype: PdfName.of("Text") }))).toBe(false);
    expect(isShared(() => from.add([font()]))).toBe(false);
  });

  it("leaves what is in the other document already", () => {
    const [from, to] = [ObjectStore.create(), ObjectStore.create()];
    const copier = new ObjectCopier(from, to);
    const copied = (ref: PdfRef) => (copier.copy(ref).value as PdfDict).raw("FontDescriptor");
    const [, there] = [to.add(null), to.add(new PdfDict({ Type: PdfName.of("FontDescriptor") }))];
    const font = from.add(new PdfDict({ Type: PdfName.of("Font"), FontDescriptor: there }));
    // It has the same number, but is something else
    const other = from.add(new PdfDict({ Type: PdfName.of("Font"), FontDescriptor: 1 }));

    expect(other.num).toBe(there.num);
    expect(copied(font)).toBe(there);
    expect(copied(other)).toBe(1);
  });

  // The filter names a method of the other file. With a password, the stream was not encrypted in the new one
  it("leaves out how a stream was encrypted", () => {
    const [from, to] = [ObjectStore.create(), ObjectStore.create()];
    const stream = new PdfStream(
      new PdfDict({
        Filter: [PdfName.of("Crypt"), PdfName.of("FlateDecode")],
        DecodeParms: [
          new PdfDict({ Name: PdfName.of("Identity") }),
          new PdfDict({ Predictor: 12 }),
        ],
      }),
      new Uint8Array(1),
    );
    const { dict } = new ObjectCopier(from, to).copy(stream) as PdfStream;

    expect(dict.array("Filter")).toEqual([PdfName.of("FlateDecode")]);
    expect(
      dict.array("DecodeParms")!.map(params => (params as PdfDict).number("Predictor")),
    ).toEqual([12]);
    expect(stream.dict.array("Filter")).toHaveLength(2);
  });

  it("looks only once at what cannot be shared", () => {
    const [from, to] = [ObjectStore.create(), ObjectStore.create()];
    const mask = from.add(new PdfDict({ Type: PdfName.of("Mask") }));
    const page = from.add(new PdfDict({ Type: PdfName.of("Page") }));
    const many = from.add([...Array.from({ length: 50_000 }, () => mask), page]);
    const states = Array.from({ length: 20_000 }, () =>
      from.add(new PdfDict({ Type: PdfName.of("ExtGState"), Many: many })),
    );

    // This took 18 seconds
    expect(new Set(new ObjectCopier(from, to).copy(states)).size).toBe(states.length);
  });
});

describe("SharedObjects", () => {
  it("compares only a few of those that look the same at first", () => {
    const shared = new SharedObjects(ObjectStore.create());
    const picture = (i: number): PdfStream => {
      const data = new Uint8Array(8192);

      // At the end, where not every byte is looked at
      new DataView(data.buffer).setUint16(8189, i);

      return new PdfStream(new PdfDict({ Subtype: PdfName.of("Image") }), data);
    };
    const count = 3000;
    // Each was compared with all others, which took half a minute
    const refs = Array.from({ length: count }, (_, i) => shared.add(picture(i)));

    expect(new Set(refs).size).toBe(count);
    expect(shared.add(picture(1))).toBe(refs[1]);
  });
});
