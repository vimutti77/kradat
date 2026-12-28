import { bytesOf, makePdf, makePdfText, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { ByteBuffer } from "./bytes";
import { decodeStream } from "./filters";
import { formatNumber, serialize } from "./serialize";
import { ObjectStore } from "./store";
import { PdfDict, PdfName, PdfRef, PdfStream, PdfString, type PdfValue } from "./values";
import { writeFile, writeUpdate } from "./writer";

function write(value: PdfValue): string {
  const out = new ByteBuffer();

  serialize(out, value, ref => ref.toString());

  return textOf(out.finish());
}

describe("numbers", () => {
  it("are written without exponents", () => {
    const numbers: Array<[number, string]> = [
      [0, "0"],
      [-0, "0"],
      [42, "42"],
      [-1.5, "-1.5"],
      [0.1, "0.1"],
      [1e21, "1000000000000000000000"],
      [1.5e-7, "0.00000015"],
      [-2e-8, "-0.00000002"],
      [1e-300, "0"],
      [-1e-300, "0"],
    ];

    for (const [number, text] of numbers) {
      expect(formatNumber(number)).toBe(text);
    }
  });

  it("have to be numbers", () => {
    expect(() => formatNumber(NaN)).toThrow("NaN");
    expect(() => formatNumber(Infinity)).toThrow("Infinity");
  });
});

describe("values", () => {
  it("are written with as few spaces as possible", () => {
    expect(
      write([
        1,
        2,
        true,
        null,
        PdfName.of("A"),
        3,
        PdfString.ofText("x"),
        4,
        new PdfDict({ B: 1, C: PdfName.of("D"), E: [new PdfRef(ObjectStore.create(), 7)] }),
      ]),
    ).toBe("[1 2 true null/A 3(x)4<</B 1/C/D/E[7 0 R]>>]");
  });

  it("escape what has a meaning", () => {
    expect(write(PdfName.of("A B#(ก"))).toBe("/A#20B#23#28#e0#b8#81");
    expect(write(PdfName.of("A\n"))).toBe("/A#0a");
    expect(write(PdfName.of("AB+C-D_1.2,Bold"))).toBe("/AB+C-D_1.2,Bold");
    expect(write(PdfName.of(""))).toBe("/");
    // It would become the start of what follows
    expect(write([PdfName.of(""), 1, PdfName.of(""), PdfName.of("A")])).toBe("[/ 1//A]");
    expect(write(new PdfDict({ "": true, A: PdfName.of("") }))).toBe("<</ true/A/>>");
    // Its second half is U+DC80, which on its own is a byte that is not UTF-8
    expect(write(PdfName.of("💀"))).toBe("/#f0#9f#92#80");
    expect(write(PdfName.of("💀\udce9"))).toBe("/#f0#9f#92#80#e9");
    expect(write(PdfString.ofText("(a\\b)\r\n"))).toBe("(\\(a\\\\b\\)\\r\n)");
    expect(write(new PdfString(Uint8Array.of(0, 0xab), true))).toBe("<00ab>");
  });
});

/** A document with objects of all kinds */
function sample(): ObjectStore {
  return ObjectStore.open(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 2 0 R/Extra 4 0 R>>",
        4: "<</Text(\\(ok\\)\\r)/Data 5 0 R/Gone 6 0 R/Number -0.25>>",
        5: streamSource("data ".repeat(100), "/A 1"),
        7: "(not reachable)",
      },
      trailer: "/ID[<01><02>]",
    }),
  );
}

function expectSample(store: ObjectStore): void {
  const extra = store.trailer.dict("Root")?.dict("Extra");
  const data = extra?.stream("Data");

  expect(extra?.text("Text")).toBe("(ok)\r");
  expect(extra?.number("Number")).toBe(-0.25);
  expect(extra?.get("Gone")).toBeUndefined();
  expect(data?.dict.number("A")).toBe(1);
  expect(data && textOf(decodeStream(data).data)).toBe("data ".repeat(100));
  expect(store.source?.xrefStart).toBeDefined();
}

describe("writeFile", () => {
  for (const objectStreams of [true, false]) {
    describe(objectStreams ? "with object streams" : "with a table", () => {
      it("writes what can be reached, with the same numbers", () => {
        const { bytes } = writeFile(sample(), { objectStreams });
        const store = ObjectStore.open(bytes);

        expectSample(store);
        expect(store.numbers().filter(num => num < 8)).toEqual([1, 2, 3, 4, 5]);
        expect(store.source?.xrefIsStream).toBe(objectStreams);
      });

      it("gives a source to go on from", () => {
        const store = sample();

        store.rebase(writeFile(store, { objectStreams }).source);
        expect(store.changes().size).toBe(0);

        store.trailer.dict("Root")?.set("New", 1);

        const updated = ObjectStore.open(writeUpdate(store).bytes);

        expectSample(updated);
        expect(updated.trailer.dict("Root")?.number("New")).toBe(1);
      });
    });
  }

  it("raises the version if it has to", () => {
    const header = (options: Parameters<typeof writeFile>[1]): string =>
      textOf(writeFile(sample(), options).bytes.subarray(0, 8));

    expect(header({})).toBe("%PDF-1.7");
    expect(header({ version: "1.4" })).toBe("%PDF-1.5");
    expect(header({ version: "1.4", objectStreams: false })).toBe("%PDF-1.4");
    expect(header({ version: "2.0" })).toBe("%PDF-2.0");
  });

  it("keeps the first part of the ID, and changes the second", () => {
    const store = ObjectStore.open(writeFile(sample()).bytes);
    const [first, second] = (store.trailer.array("ID") ?? []) as PdfString[];

    expect([...first.bytes]).toEqual([1]);
    expect(second.bytes).toHaveLength(16);
  });

  it("lists unused numbers as free, or in ranges if there are many", () => {
    const store = ObjectStore.create();
    const objects: Record<number, string> = {
      1: "<</Pages 40 0 R/Far 90000 0 R>>",
      40: "<</Kids[]>>",
      90000: "(far)",
    };
    const source = ObjectStore.open(makePdf({ objects }));
    const text = textOf(writeFile(source, { objectStreams: false }).bytes);

    expect(store.size).toBe(1);
    expect(text).toMatch(/xref\n0 41\n0000000000 65535 f \n/);
    expect(text).toMatch(/\n90000 1\n\d{10} 00000 n \n/);
    expect(ObjectStore.open(bytesOf(text)).get(90000)).toBeInstanceOf(PdfString);
  });

  it("makes objects of the streams that are inside of others", () => {
    const store = sample();

    store.trailer.dict("Root")?.set("Direct", new PdfStream(new PdfDict(), bytesOf("inside")));

    const root = ObjectStore.open(writeFile(store).bytes).trailer.dict("Root");

    expect(textOf(root?.stream("Direct")?.data ?? new Uint8Array(0))).toBe("inside");
  });

  it("refuses references to another document", () => {
    const store = sample();

    store.trailer.dict("Root")?.set("Foreign", ObjectStore.create().add(1));

    expect(() => writeFile(store)).toThrow("belongs to another document");
  });

  it("does not compress metadata, which other programs search for", () => {
    const store = sample();

    store.trailer
      .dict("Root")
      ?.set(
        "Metadata",
        new PdfStream(new PdfDict({ Type: PdfName.of("Metadata") }), bytesOf("<x>".repeat(100))),
      );

    expect(textOf(writeFile(store).bytes)).toContain("<x>".repeat(100));
  });
});

describe("writeUpdate", () => {
  it("leaves the original bytes, and adds only what changed", () => {
    const store = sample();
    const original = store.source?.bytes ?? new Uint8Array(0);

    store.trailer
      .dict("Root")
      ?.dict("Extra")
      ?.set("New", store.add(PdfString.ofText("new")));

    const { bytes } = writeUpdate(store);
    const added = textOf(bytes.subarray(original.length));

    expect([...bytes.subarray(0, original.length)]).toEqual([...original]);
    expect([...added.matchAll(/(\d+) 0 obj/g)].map(([, num]) => num)).toEqual(["4", "8"]);

    const updated = ObjectStore.open(bytes);

    expectSample(updated);
    expect(updated.trailer.dict("Root")?.dict("Extra")?.text("New")).toBe("new");
  });

  it("gives the same file if nothing changed", () => {
    const store = sample();

    store.get(4);

    expect(writeUpdate(store).bytes).toEqual(store.source?.bytes as Uint8Array<ArrayBuffer>);
  });

  it("sees changes of what is in the trailer itself", () => {
    // They were lost, because the trailer of the file was changed as well
    const file = makePdf({ objects: ONE_PAGE, trailer: "/Info<</Title(Old)>>" });
    const store = ObjectStore.open(file);

    expect(writeUpdate(store).bytes).toEqual(file);

    for (const title of ["New", "Newer"]) {
      store.trailer.dict("Info")!.set("Title", PdfString.ofText(title));

      const written = writeUpdate(store);
      const again = ObjectStore.open(written.bytes);

      expect(again.trailer.dict("Info")?.text("Title")).toBe(title);
      expect(again.trailer.raw("Info")).toBeInstanceOf(PdfRef);
      store.rebase(written.source);
    }
  });

  it("leaves out new objects that nothing leads to", () => {
    const store = sample();
    const inner = store.add(PdfString.ofText("inner"));
    const outer = store.add([inner]);

    expect(writeUpdate(store).bytes).toEqual(store.source?.bytes as Uint8Array<ArrayBuffer>);

    store.trailer.dict("Root")?.set("New", outer);
    store.rebase(writeUpdate(store).source);

    const updated = ObjectStore.open(store.source?.bytes as Uint8Array<ArrayBuffer>);

    expect(updated.trailer.dict("Root")?.array("New")).toHaveLength(1);
    expect((updated.get(inner.num) as PdfString).text).toBe("inner");
  });

  // An unchanged object refers to it, so nothing that was changed leads to it
  it("keeps new objects that were missing in the file", () => {
    const objects = { ...ONE_PAGE, 1: "<</Pages 2 0 R/Missing 5 0 R>>", 6: "(last)" };
    const store = ObjectStore.open(makePdf({ objects }));

    store.set(store.ref(5), PdfString.ofText("found"));

    const updated = ObjectStore.open(writeUpdate(store).bytes);

    expect(updated.trailer.dict("Root")?.text("Missing")).toBe("found");
  });

  it("frees removed objects", () => {
    const store = sample();

    store.remove(store.ref(5));
    store.rebase(writeUpdate(store).source);

    const updated = ObjectStore.open(writeUpdate(store).bytes);

    expect(updated.get(5)).toBeNull();
    expect(updated.numbers()).toEqual([1, 2, 3, 4, 7]);
  });

  it("can follow another update", () => {
    const store = sample();

    for (const count of [1, 2, 3]) {
      store.trailer.dict("Root")?.set("Count", count);
      store.rebase(writeUpdate(store).source);
    }

    const bytes = store.source?.bytes ?? new Uint8Array(0);

    expect(textOf(bytes).match(/startxref/g)).toHaveLength(4);
    expect(ObjectStore.open(bytes).trailer.dict("Root")?.number("Count")).toBe(3);
  });

  it("keeps generations", () => {
    const text = makePdfText({ objects: { ...ONE_PAGE, 4: "(four)" } })
      .replace("4 0 obj", "4 3 obj")
      .replace("/Type/Catalog", "/X 4 3 R/Ab 1")
      .replace(/(\n4 1\n\d+) 00000/, "$1 00003");
    const store = ObjectStore.open(bytesOf(text));

    store.set(store.ref(4), PdfString.ofText("changed"));
    store.trailer.dict("Root")?.set("New", 1);

    const added = textOf(writeUpdate(store).bytes.subarray(text.length));

    expect(added).toContain("4 3 obj");
    expect(added).toContain("/X 4 3 R");
    expect(added).toMatch(/\n4 1\n\d{10} 00003 n/);
  });

  it("keeps what comes before the header", () => {
    const store = ObjectStore.open(makePdf({ objects: ONE_PAGE, junk: "junk\n" }));

    store.trailer.dict("Root")?.set("New", 1);

    const { bytes } = writeUpdate(store);

    expect(textOf(bytes.subarray(0, 9))).toBe("junk\n%PDF");
    expect(ObjectStore.open(bytes).trailer.dict("Root")?.number("New")).toBe(1);
  });

  it("starts on a new line", () => {
    const text = makePdfText({ objects: ONE_PAGE }).trimEnd();
    const store = ObjectStore.open(bytesOf(text));

    store.trailer.dict("Root")?.set("New", 1);

    expect(textOf(writeUpdate(store).bytes)).toContain("%%EOF\n1 0 obj");
  });

  it("is refused for new documents", () => {
    expect(() => writeUpdate(ObjectStore.create())).toThrow("new document");
  });

  // An update behind a stream without an end became part of the stream
  it("is refused for files that are too damaged", () => {
    const text = makePdfText({ objects: { ...ONE_PAGE, 4: streamSource("cut off ".repeat(20)) } });
    const store = ObjectStore.open(bytesOf(text.slice(0, text.indexOf("cut off") + 50)));

    store.trailer.dict("Root")?.set("New", 1);

    expect(() => writeUpdate(store)).toThrow("damaged");
    expect(ObjectStore.open(writeFile(store).bytes).trailer.dict("Root")?.number("New")).toBe(1);
  });
});
