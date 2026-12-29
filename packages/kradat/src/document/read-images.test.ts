import { bytesOf, makeJpeg, readPngFile } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { Box } from "../graphics/matrix";
import type { PageImage } from "../graphics/page-image";
import { writePng } from "../graphics/write-png";
import { type DictEntries, PdfDict, PdfName, PdfStream } from "../syntax/values";
import { PdfDocument } from "./document";
import type { PdfPage } from "./page";

const name = (text: string): PdfName => PdfName.of(text);
const dict = (entries: DictEntries): PdfDict => new PdfDict(entries);

const PNG = writePng({
  width: 2,
  height: 1,
  bits: 8,
  kind: "rgb-opacity",
  data: Uint8Array.of(1, 2, 3, 255, 4, 5, 6, 128),
});
const JPEG = makeJpeg({ width: 30, height: 20, components: 3 });

const newPage = (): PdfPage => PdfDocument.create().addPage({ size: { width: 200, height: 100 } });

const pixel = (gray: number): PdfStream =>
  new PdfStream(
    dict({
      Subtype: name("Image"),
      Width: 1,
      Height: 1,
      BitsPerComponent: 8,
      ColorSpace: name("DeviceGray"),
    }),
    Uint8Array.of(gray),
  );

/** A page of 200 by 100 with operators that can draw the images `A` and `B`, and other objects */
function pageOf(content: string, objects: DictEntries = {}, resources: DictEntries = {}): PdfPage {
  const page = newPage();

  page.dict.set(
    "Resources",
    dict({ XObject: dict({ A: pixel(1), B: pixel(2), ...objects }), ...resources }),
  );
  page.dict.set("Contents", new PdfStream(dict({}), bytesOf(content)));

  return page;
}

/** The only gray pixel of each image */
const graysOf = (page: PdfPage): number[] =>
  page.readImages().map(image => readPngFile(image.toFile().data).rows[0][0]);

const rounded = ({ x, y, width, height }: Box): number[] =>
  [x, y, width, height].map(value => Number(value.toFixed(3)));

const cornersOf = (image: PageImage): number[][] =>
  image.quad.map(({ x, y }) => [Number(x.toFixed(3)), Number(y.toFixed(3))]);

describe("Images of a page", () => {
  it("come back as they were drawn", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage({ size: { width: 200, height: 100 } });

    page.drawImage(PNG, { x: 10, y: 20, width: 40 });
    page.drawImage(JPEG, { x: 100, y: 50, width: 60 });

    const images = PdfDocument.load(pdf.save()).pages[0].readImages();
    const [first, second] = images;

    expect(images).toHaveLength(2);
    expect([first.width, first.height, rounded(first.box)]).toEqual([2, 1, [10, 20, 40, 20]]);
    expect(readPngFile(first.toFile().data).rows).toEqual([[1, 2, 3, 255, 4, 5, 6, 128]]);
    expect([second.width, second.height, rounded(second.box)]).toEqual([30, 20, [100, 50, 60, 40]]);
    expect(second.toFile()).toEqual({ data: JPEG, type: "image/jpeg", extension: "jpg" });
  });

  it("tell how they are turned", () => {
    const page = newPage();

    page.drawImage(JPEG, { x: 100, y: 10, width: 30, rotate: 90 });

    const [image] = page.readImages();

    // The top left corner of the picture stays, and the top right one is below of it
    expect(cornersOf(image)).toEqual([
      [100, 10],
      [100, 40],
      [80, 40],
      [80, 10],
    ]);
    expect(rounded(image.box)).toEqual([80, 10, 20, 30]);
  });

  it("are where people see them if the page is turned", () => {
    const page = pageOf("20 0 0 10 0 0 cm /A Do");

    page.rotation = 90;

    // The bottom left corner of the content is the top left one now
    expect(rounded(page.readImages()[0].box)).toEqual([0, 0, 10, 20]);
  });

  it("tell which of them are the same", () => {
    const page = newPage();

    page.drawImage(JPEG, { x: 0, y: 0, width: 30 });
    page.drawImage(JPEG, { x: 50, y: 0, width: 30 });
    page.drawImage(PNG, { x: 100, y: 0, width: 30 });

    const [first, second, third] = page.readImages();

    expect(first.ref).toBeDefined();
    expect(second.ref).toBe(first.ref);
    expect(third.ref === first.ref).toBe(false);
  });

  it("are found in forms, and inside of the content", () => {
    const form = new PdfStream(
      dict({
        Subtype: name("Form"),
        Matrix: [1, 0, 0, 1, 50, 0],
        Resources: dict({ XObject: dict({ C: pixel(3) }) }),
      }),
      bytesOf("10 0 0 10 0 0 cm /C Do"),
    );
    const page = pageOf(
      "q 9 0 0 9 0 0 cm /A Do Q /F Do 5 0 0 5 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x04 EI",
      { F: form },
    );

    expect(graysOf(page)).toEqual([1, 3, 4]);
    expect(rounded(page.readImages()[1].box)).toEqual([50, 90, 10, 10]);
    expect(page.readImages()[2].ref).toBeUndefined();
  });

  it("have short names inside of the content, which count more than long ones", () => {
    const page = pageOf(
      "BI /Width 9 /W 1 /H 1 /Height 9 /CS /G /BPC 8 /D [1 0] /Decode [0 1] ID \x04 EI",
    );

    expect(page.readImages().map(({ width, height }) => [width, height])).toEqual([[1, 1]]);
    expect(graysOf(page)).toEqual([251]);
  });

  it("are left out if nobody can see them", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage({ size: { width: 200, height: 100 } });
    const [shown, hidden] = [pdf.layers.add("Shown"), pdf.layers.add("Hidden", { visible: false })];

    page.drawGroup({ layer: shown }, group => group.drawImage(JPEG, { x: 0, y: 0, width: 30 }));
    page.drawGroup({ layer: hidden }, group => group.drawImage(JPEG, { x: 40, y: 0, width: 30 }));
    page.drawImage(JPEG, { x: 300, y: 0, width: 30 });

    expect(page.readImages().map(image => image.box.x)).toEqual([0]);
  });

  it("do not stop the others if one is damaged", () => {
    const page = pageOf("/X Do /N Do /A Do", { X: dict({ Subtype: name("Image") }) });

    expect(graysOf(page)).toEqual([1]);

    const broken = pageOf("/E Do /A Do", {
      E: new PdfStream(dict({ Subtype: name("Image") }), new Uint8Array(0)),
    }).readImages();

    expect(broken.map(image => image.width)).toEqual([0, 1]);
    expect(() => broken[0].toFile()).toThrow("does not tell");
  });
});
