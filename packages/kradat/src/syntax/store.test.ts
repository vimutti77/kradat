import {
  bytesOf,
  countCalls,
  makePdf,
  makePdfText,
  ONE_PAGE,
  streamSource,
  textOf,
  xrefLines,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfError } from "./errors";
import { Reader } from "./reader";
import { ObjectStore } from "./store";
import { PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "./values";

/** Whether the first page of the file can be read */
const hasPage = (store: ObjectStore): boolean =>
  store.trailer.dict("Root")?.dict("Pages")?.numbers("Kids") === undefined &&
  store.trailer.dict("Root")?.dict("Pages")?.array("Kids")?.length === 1;

const open = (text: string): ObjectStore => ObjectStore.open(bytesOf(text));

const streamText = (value: PdfValue): string | undefined =>
  value instanceof PdfStream ? textOf(value.data) : undefined;

/** Append an update with these objects */
function update(text: string, objects: Record<number, string>, trailer: string): string {
  let updated = text;
  const positions: Record<number, number> = {};

  for (const [num, source] of Object.entries(objects)) {
    positions[Number(num)] = updated.length;
    updated += `${num} 0 obj\n${source}\nendobj\n`;
  }

  return `${updated}xref\n${xrefLines(positions)}trailer\n<<${trailer}>>\nstartxref\n${updated.length}\n%%EOF\n`;
}

const lastXref = (text: string): number => Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)?.[1]);

describe("opening a file", () => {
  it("reads objects by the table", () => {
    const store = ObjectStore.open(makePdf({ objects: ONE_PAGE }));

    expect(hasPage(store)).toBe(true);
    expect(store.source?.xrefStart).toBeGreaterThan(0);
    expect(store.numbers()).toEqual([1, 2, 3]);
    expect(store.get(99)).toBeNull();
  });

  it("refuses what is not a PDF", () => {
    for (const text of ["", "Hello", "%PDF-1.7\n%%EOF", "%PDF-1.4\n1 0 obj\n<<>>\nendobj"]) {
      let error: unknown;

      try {
        open(text);
      } catch (thrown) {
        error = thrown;
      }

      expect((error as PdfError).code).toBe("invalid-file");
    }
  });

  it("takes objects from the newest update", () => {
    const original = makePdfText({ objects: { ...ONE_PAGE, 4: "(old)", 5: "(same)" } });
    const updated = update(
      original,
      { 4: "(new)" },
      `/Root 1 0 R/Size 6/Prev ${lastXref(original)}`,
    );
    const store = open(updated);

    expect(String(store.get(4))).toBe("new");
    expect(String(store.get(5))).toBe("same");
  });

  it("does not follow a circle of updates", () => {
    const text = makePdfText({ objects: ONE_PAGE });

    expect(hasPage(open(text.replace("/Size 4", `/Size 4/Prev ${lastXref(text)}`)))).toBe(true);
  });

  it("reads cross-reference streams and packed objects", () => {
    const packed = "5 0 6 6 (five)[6]";
    let text = "%PDF-1.5\n";
    const positions: number[] = [];

    for (const [num, source] of Object.entries({
      ...ONE_PAGE,
      4: streamSource(packed, "/Type/ObjStm/N 2/First 8"),
    })) {
      positions[Number(num)] = text.length;
      text += `${num} 0 obj\n${source}\nendobj\n`;
    }

    const start = text.length;
    const row = (type: number, second: number, third: number): string =>
      String.fromCharCode(type, second >> 8, second & 0xff, third);
    const rows = [
      row(0, 0, 255),
      ...[1, 2, 3, 4].map(num => row(1, positions[num], 0)),
      row(2, 4, 0),
      row(2, 4, 1),
      row(1, start, 0),
    ].join("");

    text += `7 0 obj\n${streamSource(rows, "/Type/XRef/W[1 2 1]/Size 8/Root 1 0 R")}\nendobj\nstartxref\n${start}\n%%EOF`;

    const store = open(text);

    expect(store.source?.xrefIsStream).toBe(true);
    expect(hasPage(store)).toBe(true);
    expect(String(store.get(5))).toBe("five");
    expect(store.get(6)).toEqual([6]);
  });

  it("finds objects that only a hybrid file's stream lists", () => {
    let text = "%PDF-1.5\n";
    const positions: Record<number, number> = {};

    for (const [num, source] of Object.entries({
      ...ONE_PAGE,
      4: streamSource("5 0 (hidden)", "/Type/ObjStm/N 1/First 4"),
    })) {
      positions[Number(num)] = text.length;
      text += `${num} 0 obj\n${source}\nendobj\n`;
    }

    const stream = text.length;

    text += `6 0 obj\n${streamSource("\x02\x04\x00", "/Type/XRef/W[1 1 1]/Index[5 1]/Size 7")}\nendobj\n`;

    const xref = text.length;

    // The table calls object 5 free, for readers that do not know streams
    text += `xref\n0 1\n0000000000 65535 f \n${xrefLines(positions)}5 1\n0000000000 00000 f \n`;
    text += `trailer\n<</Root 1 0 R/Size 7/XRefStm ${stream}>>\nstartxref\n${xref}\n%%EOF`;

    expect(String(open(text).get(5))).toBe("hidden");
  });
});

describe("damaged files", () => {
  const objects = { ...ONE_PAGE, 4: "(four)" };
  const text = makePdfText({ objects });

  const cases: Record<string, string> = {
    "no startxref": text.replace("startxref", "startxxxx"),
    "a wrong startxref": text.replace(/startxref\n\d+/, "startxref\n5"),
    "a startxref behind the end": text.replace(/startxref\n\d+/, "startxref\n999999"),
    "a truncated file": text.slice(0, text.indexOf("xref\n0 1")),
    "no trailer": text.slice(0, text.indexOf("trailer")),
    "junk behind the end": text + "\0".repeat(5000),
    "junk in front, not counted in the positions": makePdfText({
      objects,
      junk: "HTTP/1.1 200 OK\r\n\r\n",
    }),
    "a first number that is one too high": text.replace("xref\n0 1", "xref\n1 1"),
    "positions that are all wrong": text.replace("%PDF-1.7\n", "%PDF-1.7\n%some comment\n"),
    "a Prev of 0": text.replace("/Size 5", "/Size 5/Prev 0"),
    "a Prev that leads nowhere": text.replace("/Size 5", "/Size 5/Prev 7"),
    "entries without spaces at their ends": text.replaceAll(" \n", "\n"),
    "a wrong count of entries": text.replace("xref\n0 1", "xref\n0 9"),
    "a wrong Root": text.replace("/Root 1 0 R", "/Root 3 0 R"),
  };

  for (const [name, source] of Object.entries(cases)) {
    it(`can have ${name}`, () => {
      const store = open(source);

      expect(hasPage(store)).toBe(true);
      expect(String(store.get(4))).toBe("four");
    });
  }

  it("can have junk in front that the positions count", () => {
    const junk = "junk\n";
    const shifted = text
      .replace(
        /(\d{10}) 00000 n/g,
        (_, pos: string) => `${String(Number(pos) + junk.length).padStart(10, "0")} 00000 n`,
      )
      .replace(/startxref\n(\d+)/, (_, pos: string) => `startxref\n${Number(pos) + junk.length}`);
    const store = open(junk + shifted);

    expect(String(store.get(4))).toBe("four");
    expect(store.source?.xrefStart).toBeDefined();
  });

  it("can have one wrong position", () => {
    const position = String(text.indexOf("4 0 obj")).padStart(10, "0");
    const store = open(text.replace(position, "0000000012"));

    expect(store.source?.xrefStart).toBeDefined();
    expect(String(store.get(4))).toBe("four");
  });

  it("use the last of several objects with a number", () => {
    const store = open(`${text.slice(0, text.indexOf("xref\n0 1"))}4 0 obj (newer) endobj`);

    expect(String(store.get(4))).toBe("newer");
  });

  // The search began again for each length that was not found yet, so 4000 pages took minutes or all of the stack
  it("are found if the table is wrong and the lengths of streams are objects behind them", () => {
    const pages = Array.from({ length: 50 }, (_, i) => 10 + i * 2);
    const file = makePdfText({
      objects: {
        ...ONE_PAGE,
        ...Object.fromEntries(
          pages.flatMap(num => [
            [num, `<</Length ${num + 1} 0 R>>\nstream\nendobj ${num}\nendstream`],
            [num + 1, `${`endobj ${num}`.length}`],
          ]),
        ),
      },
    });
    let read: Array<string | undefined> = [];
    const count = countCalls(Reader.prototype, "value", () => {
      const store = open(file.replace(/^\d{10} 00000 n/gm, "0000000001 00000 n"));

      read = pages.map(num => streamText(store.get(num)));
    });

    expect(read).toEqual(pages.map(num => `endobj ${num}`));
    expect(count).toBeLessThan(1000);
  });

  // The text was taken for the beginning of an object, and the comment lost everything after it
  it("do not end at a text that looks like an object, also below an object without an end", () => {
    const store = open(
      `%PDF-1.7\n1 0 obj${ONE_PAGE[1]}endobj\n2 0 obj${ONE_PAGE[2]}endobj\n3 0 obj${ONE_PAGE[3]}endobj\n` +
        "4 0 obj\n<</Title(smile :( now)>>\nendobj\n" +
        "5 0 obj\n<</Contents(It begins with 12 0 obj and ends)/T(Mali)>>\nendobj\ntrailer\n<</Root 1 0 R>>",
    );
    const comment = store.get(5) as PdfDict;

    expect(comment.text("Contents")).toBe("It begins with 12 0 obj and ends");
    expect(comment.text("T")).toBe("Mali");
    expect(store.get(12)).toBeNull();
  });

  // Each was read to find the end of the one before it, until the stack was full
  it("can have streams that give another stream as their length, again and again", () => {
    const pages = Array.from({ length: 4000 }, (_, i) => 10 + i);
    const file = makePdfText({
      objects: {
        ...ONE_PAGE,
        ...Object.fromEntries(
          pages.map(num => [num, `<</Length ${num + 1} 0 R>>\nstream\ntext ${num}\nendstream`]),
        ),
      },
    });

    // All of them behind the first one are read for it
    for (const order of [pages, pages.toReversed()]) {
      const store = open(file);
      const read = new Map(order.map(num => [num, streamText(store.get(num))]));

      expect(pages.map(num => read.get(num))).toEqual(pages.map(num => `text ${num}`));
    }
  });

  // A text that is not closed made all others end at the next number that looks like an object
  it("can have no endobj at all", () => {
    const store = open(
      `%PDF-1.7\n1 0 obj\n${ONE_PAGE[1]}\n2 0 obj\n${ONE_PAGE[2]}\n3 0 obj\n${ONE_PAGE[3]}\n` +
        "4 0 obj\n<</Title(smile :( now)>>\n5 0 obj\n<</Title(It says 3 0 obj here)>>\n6 0 obj\n(six)\n" +
        "trailer\n<</Root 1 0 R>>",
    );

    expect(hasPage(store)).toBe(true);
    expect((store.get(5) as PdfDict).text("Title")).toBe("It says 3 0 obj here");
    expect(String(store.get(6))).toBe("six");
  });

  // Each of them moved all others, so a file with 300,000 trailers took minutes on Node.js
  it("can have many trailers", () => {
    const count = countCalls(Array.prototype, "unshift", () => {
      const opened = open(
        `${text.slice(0, text.indexOf("xref\n0 1"))}${"trailer\n<</Info 4 0 R>>\n".repeat(1000)}`,
      );

      expect(hasPage(opened)).toBe(true);
    });

    expect(count).toBeLessThan(100);
  });

  it("do not take objects from inside of a stream", () => {
    const inner = "4 0 obj (inner) endobj";
    const store = open(
      `%PDF-1.7\n${Object.entries({ ...objects, 5: streamSource(inner) })
        .map(([num, source]) => `${num} 0 obj\n${source}\nendobj\n`)
        .join("")}`,
    );

    expect(String(store.get(4))).toBe("four");
    expect(streamText(store.get(5))).toBe(inner);
  });

  it("find packed objects without a table, also the catalog", () => {
    const packed = "1 0 4 30 <</Type/Catalog/Pages 2 0 R>> (packed)";
    const store = open(
      `%PDF-1.7\n2 0 obj${ONE_PAGE[2]}endobj 3 0 obj${ONE_PAGE[3]}endobj\n5 0 obj\n${streamSource(
        packed,
        "/Type/ObjStm/N 2/First 9",
      )}\nendobj`,
    );

    expect(hasPage(store)).toBe(true);
    expect(String(store.get(4))).toBe("packed");
  });
});

// Found by comparing with what other readers had to learn
describe("traps", () => {
  const recovered = (objects: Record<number, string>, rest = ""): ObjectStore =>
    open(
      `%PDF-1.7\n${Object.entries(objects)
        .map(([num, source]) => `${num} 0 obj\n${source}\nendobj\n`)
        .join("")}${rest}`,
    );

  it("a position inside of a number is not that of an object", () => {
    const text = makePdfText({ objects: { ...ONE_PAGE, 14: "(fourteen)", 4: "(four)" } });
    // Object 4 is said to be where the 4 of 14 is
    const wrong = text.indexOf("14 0 obj") + 1;
    const store = open(text.replace(/(\n4 1\n)\d+/, `$1${String(wrong).padStart(10, "0")}`));

    expect(String(store.get(4))).toBe("four");
  });

  it("the word trailer in a stream is not a trailer", () => {
    const store = recovered(
      { ...ONE_PAGE, 4: "<</Pages 2 0 R/Wrong true>>", 5: streamSource("trailer <</Root 4 0 R>>") },
      "trailer\n<</Root 1 0 R>>",
    );
    const last = recovered({
      ...ONE_PAGE,
      4: "<</Pages 2 0 R/Wrong true>>",
      5: streamSource("trailer <</Root 4 0 R>>"),
    });

    expect(store.trailer.ref("Root")?.num).toBe(1);
    expect(last.trailer.ref("Root")?.num).toBe(1);
  });

  it("the length of a cross-reference stream can be an object that it lists itself", () => {
    const objects = { ...ONE_PAGE, 4: "12" };
    let text = "%PDF-1.5\n";
    const rows = [String.fromCharCode(0, 0)];

    for (const [num, source] of Object.entries(objects)) {
      rows.push(String.fromCharCode(1, text.length));
      text += `${num} 0 obj ${source} endobj\n`;
    }

    rows.push(String.fromCharCode(1, text.length));

    const start = text.length;

    text += `5 0 obj\n<</Type/XRef/W[1 1 0]/Size 6/Root 1 0 R/Length 4 0 R>>\nstream\n${rows.join("")}\nendstream endobj\nstartxref\n${start}\n%%EOF`;

    const store = open(text);

    expect(store.source?.xrefIsStream).toBe(true);
    expect(store.get(4)).toBe(12);
  });

  it("one line end belongs to endstream, not all of them", () => {
    const read = (source: string): string | undefined =>
      streamText(recovered({ ...ONE_PAGE, 4: source }).get(4));

    expect(read("<<>>\nstream\ndata\r\nendstream")).toBe("data\r");
    expect(read("<<>>\nstream\r\ndata\r\r\nendstream")).toBe("data\r");
    expect(read("<<>>\nstream\r\ndata\nendstream")).toBe("data");
    expect(read("<<>>\nstream\ndata\n\nendstream")).toBe("data\n");
  });

  it("object 0 never exists, whatever the file says", () => {
    const store = recovered({ ...ONE_PAGE, 0: "(zero)", 4: "<</Missing 77 0 R>>" });

    expect(store.get(0)).toBeNull();
    expect((store.get(4) as PdfDict).get("Missing")).toBeUndefined();
  });

  it("a table that starts with object 1 is only wrong if its objects say so", () => {
    // Object 1 was deleted here, and has the entry that belongs to object 0
    const original = makePdfText({ objects: { ...ONE_PAGE, 4: "(four)", 5: "<</Pages 2 0 R>>" } });
    const position = original.length;
    const updated = `${original}2 0 obj\n${ONE_PAGE[2]}\nendobj\nxref\n1 2\n0000000000 65535 f \n${String(position).padStart(10, "0")} 00000 n \ntrailer\n<</Root 5 0 R/Size 6/Prev ${lastXref(original)}>>\nstartxref\n${position + ONE_PAGE[2].length + 16}\n%%EOF`;
    const store = open(updated);

    expect(store.source?.xrefStart).toBeDefined();
    expect(store.get(1)).toBeNull();
    expect(hasPage(store)).toBe(true);
  });
});

describe("streams", () => {
  const read = (source: string, more: Record<number, string> = {}): string | undefined =>
    streamText(ObjectStore.open(makePdf({ objects: { ...ONE_PAGE, 4: source, ...more } })).get(4));

  it("have the length that the dictionary says, if it is right", () => {
    expect(read(streamSource("data"))).toBe("data");
    // The word is part of the data here
    expect(read(streamSource("a endstream b"))).toBe("a endstream b");
    expect(read("<</Length 5 0 R>>\nstream\r\ndata\r\nendstream", { 5: "4" })).toBe("data");
  });

  it("end at endstream if the length is wrong, missing, or leads in a circle", () => {
    for (const length of [
      "/Length 2",
      "/Length 9999",
      "/Length -1",
      "",
      "/Length 4 0 R",
      "/Length 99 0 R",
    ]) {
      expect(read(`<<${length}>>\nstream\ndata\nendstream`)).toBe("data");
      expect(read(`<<${length}>>\nstream\r\ndata\r\nendstream`)).toBe("data");
    }
  });

  it("can start with unusual line ends", () => {
    expect(read("<</Length 4>>\nstream\rdata\nendstream")).toBe("data");
    expect(read("<</Length 4>>stream  \r\ndata\nendstream")).toBe("data");
    expect(read("<</Length 4>>\nstream\ndataendstream")).toBe("data");
  });

  it("can lack endstream", () => {
    expect(read("<</Length 4>>\nstream\ndata\n")).toBe("data");
    expect(read("<<>>\nstream\ndata")).toBe("data");
  });

  it("do not keep the length, which the data has itself", () => {
    const store = ObjectStore.open(
      makePdf({
        objects: { ...ONE_PAGE, 4: "<</Length 5 0 R/A 1>>\nstream\ndata\nendstream", 5: "4" },
      }),
    );

    expect((store.get(4) as PdfStream).dict.keys()).toEqual(["A"]);
  });
});

describe("ObjectStore", () => {
  const openObjects = (more: Record<number, string>): ObjectStore =>
    ObjectStore.open(makePdf({ objects: { ...ONE_PAGE, ...more } }));

  it("has one reference and one value for each object", () => {
    const store = openObjects({ 4: "<</A 5 0 R>>", 5: "<<>>" });

    expect(store.ref(5)).toBe(store.ref(5));
    expect(store.get(4)).toBe(store.get(4));
    expect((store.get(4) as PdfDict).raw("A")).toBe(store.ref(5));
    expect(store.refOf(store.get(5))).toBe(store.ref(5));
  });

  it("adds, replaces and removes objects", () => {
    const store = openObjects({});
    const added = store.add(new PdfDict({ A: 1 }));

    expect(added.num).toBe(4);
    expect((added.value as PdfDict).number("A")).toBe(1);

    const old = added.value;

    store.set(added, 5);
    expect(added.value).toBe(5);
    expect(store.refOf(old)).toBeUndefined();

    store.remove(added);
    expect(added.value).toBeNull();
    expect(store.numbers()).toEqual([1, 2, 3]);
  });

  it("does not take references of another document", () => {
    const [a, b] = [ObjectStore.create(), ObjectStore.create()];

    expect(() => a.set(b.add(1), 2)).toThrow("another document");
  });

  it("knows what has changed, at any depth", () => {
    const store = openObjects({
      4: "<</A[1<</B(x)>>]>>",
      5: streamSource("data"),
      6: "7",
      7: "(7)",
    });

    for (const num of store.numbers()) {
      store.get(num);
    }

    expect([...store.changes().keys()]).toEqual([]);

    const nested = (store.get(4) as PdfDict).array("A")?.[1] as PdfDict;

    nested.set("B", PdfString.ofText("y"));
    (store.get(5) as PdfStream).setData(bytesOf("atad"));
    store.remove(store.ref(6));

    const added = store.add(null);

    expect([...store.changes()].map(([num, value]) => [num, value === null])).toEqual([
      [4, false],
      [5, false],
      [6, true],
    ]);

    // Back to what it was
    nested.set("B", PdfString.ofText("x"));
    expect(store.changes().has(4)).toBe(false);
    expect(store.changes().has(added.num)).toBe(false);
  });

  it("does not give a new object the number of a reference that leads nowhere", () => {
    const store = openObjects({ 4: "<</Missing 5 0 R/Far 5000 0 R>>" });

    store.add(PdfString.ofText("new"));

    expect((store.get(4) as PdfDict).get("Missing")).toBeUndefined();
  });

  describe("tidy", () => {
    it("makes objects of streams, and references of what is an object already", () => {
      const store = openObjects({ 4: "<<>>" });
      const value = new PdfDict({
        Page: store.get(3),
        List: [new PdfStream(new PdfDict(), bytesOf("x"))],
        Plain: new PdfDict({ A: 1 }),
      });

      store.tidy(value);

      expect(value.raw("Page")).toBe(store.ref(3));
      expect(value.array("List")?.[0]).toBe(store.ref(5));
      expect(value.raw("Plain")).toBeInstanceOf(PdfDict);
    });

    // A name is the same JavaScript object wherever it is, so it looked like object 4
    it("leaves names and strings alone, also if an object is one", () => {
      const store = openObjects({ 4: "/Yes", 5: "<</AS/Yes>>" });

      store.get(4);
      store.get(5);

      expect(store.changes().size).toBe(0);
      expect((store.get(5) as PdfDict).raw("AS")).toBe(PdfName.of("Yes"));
    });

    it("refuses a value that contains itself", () => {
      const store = openObjects({});
      const inner = new PdfDict();
      const value = new PdfDict({ Inner: inner });

      inner.set("Back", value);

      expect(() => store.tidy(value)).toThrow("contains itself");
    });
  });
});
