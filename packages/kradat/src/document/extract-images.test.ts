import { bytesOf, makeJpeg, makeProfile, readPngFile } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { drawGroup } from "../graphics/draw-group";
import { drawImage } from "../graphics/draw-image";
import type { Box } from "../graphics/matrix";
import { extractImages, type PageImage } from "../graphics/page-image";
import { saveImage } from "../graphics/save-image";
import { writePng } from "../graphics/write-png";
import type { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfStream, type PdfValue } from "../syntax/values";
import { createPdf, type CreatePdfOptions } from "./create";
import { addLayer } from "./layers";
import { loadPdf } from "./load";
import type { PdfPage } from "./page";
import { addPage } from "./pages";
import { savePdf } from "./save";
import { updatePage } from "./update-page";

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

const newPage = (options?: CreatePdfOptions): PdfPage =>
  addPage(createPdf(options), { size: { width: 200, height: 100 } });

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
function pageOf(
  content: string,
  objects: DictEntries = {},
  resources: DictEntries = {},
  options?: CreatePdfOptions,
): PdfPage {
  const page = newPage(options);

  page.dict.set(
    "Resources",
    dict({ XObject: dict({ A: pixel(1), B: pixel(2), ...objects }), ...resources }),
  );
  page.dict.set("Contents", new PdfStream(dict({}), bytesOf(content)));

  return page;
}

/** The only gray pixel of each image */
const graysOf = (page: PdfPage): number[] =>
  extractImages(page).map(image => readPngFile(saveImage(image)!.data).rows[0][0]);

const rounded = ({ x, y, width, height }: Box): number[] =>
  [x, y, width, height].map(value => Number(value.toFixed(3)));

const cornersOf = (image: PageImage): number[][] =>
  image.quad.map(({ x, y }) => [Number(x.toFixed(3)), Number(y.toFixed(3))]);

describe("Images of a page", () => {
  it("come back as they were drawn", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 100 } });

    drawImage(page, { image: PNG, x: 10, y: 20 }, { width: 40 });
    drawImage(page, { image: JPEG, x: 100, y: 50 }, { width: 60 });

    const images = extractImages(loadPdf(savePdf(pdf)).pages[0]);
    const [first, second] = images;

    expect(images).toHaveLength(2);
    expect([first.width, first.height, rounded(first.box)]).toEqual([2, 1, [10, 20, 40, 20]]);
    expect(readPngFile(saveImage(first)!.data).rows).toEqual([[1, 2, 3, 255, 4, 5, 6, 128]]);
    expect([second.width, second.height, rounded(second.box)]).toEqual([30, 20, [100, 50, 60, 40]]);
    expect(saveImage(second)).toEqual({ data: JPEG, type: "image/jpeg", extension: "jpg" });
  });

  it("can be the JPEG 2000 files of the document", () => {
    const image = new PdfStream(
      dict({ Subtype: name("Image"), Filter: name("JPXDecode") }),
      Uint8Array.of(9),
    );
    const [found] = extractImages(pageOf("/C Do", { C: image }));

    expect(saveImage(found, { keepOriginal: true })).toEqual({
      data: Uint8Array.of(9),
      type: "image/jp2",
      extension: "jp2",
    });
  });

  it("tell how they are turned", () => {
    const page = newPage();

    drawImage(page, { image: JPEG, x: 100, y: 10 }, { width: 30, rotate: 90 });

    const [image] = extractImages(page);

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

    updatePage(page, { rotation: 90 });

    // The bottom left corner of the content is the top left one now
    expect(rounded(extractImages(page)[0].box)).toEqual([0, 0, 10, 20]);
  });

  it("tell which of them are the same", () => {
    const page = newPage();

    drawImage(page, { image: JPEG, x: 0, y: 0 }, { width: 30 });
    drawImage(page, { image: JPEG, x: 50, y: 0 }, { width: 30 });
    drawImage(page, { image: PNG, x: 100, y: 0 }, { width: 30 });

    const [first, second, third] = extractImages(page);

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
    expect(rounded(extractImages(page)[1].box)).toEqual([50, 90, 10, 10]);
    expect(extractImages(page)[2].ref).toBeUndefined();
  });

  it("have short names inside of the content, which count more than long ones", () => {
    const page = pageOf(
      "BI /Width 9 /W 1 /H 1 /Height 9 /CS /G /BPC 8 /D [1 0] /Decode [0 1] ID \x04 EI",
    );

    expect(extractImages(page).map(({ width, height }) => [width, height])).toEqual([[1, 1]]);
    expect(graysOf(page)).toEqual([251]);
  });

  it("are left out if nobody can see them", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 100 } });
    const [shown, hidden] = [addLayer(pdf, "Shown"), addLayer(pdf, "Hidden", { visible: false })];

    drawGroup(page, { layer: shown }, group =>
      drawImage(group, { image: JPEG, x: 0, y: 0 }, { width: 30 }),
    );
    drawGroup(page, { layer: hidden }, group =>
      drawImage(group, { image: JPEG, x: 40, y: 0 }, { width: 30 }),
    );
    drawImage(page, { image: JPEG, x: 300, y: 0 }, { width: 30 });

    expect(extractImages(page).map(image => image.box.x)).toEqual([0]);
  });

  it("are left out if a rule about layers hides them", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 100 } });
    const [shown, hidden] = [addLayer(pdf, "Shown"), addLayer(pdf, "Hidden", { visible: false })];
    const rule = (...VE: PdfValue[]) => dict({ Type: name("OCMD"), VE });

    page.dict.set(
      "Resources",
      dict({
        XObject: dict({ A: pixel(1), B: pixel(2) }),
        Properties: dict({
          Both: rule(name("And"), shown.ref, hidden.ref),
          Other: rule(name("Not"), hidden.ref),
        }),
      }),
    );
    page.dict.set(
      "Contents",
      new PdfStream(dict({}), bytesOf("/OC /Both BDC /A Do EMC /OC /Other BDC /B Do EMC")),
    );

    expect(graysOf(page)).toEqual([2]);
  });

  it("do not stop the others if one is damaged", () => {
    const page = pageOf("/X Do /N Do /A Do", { X: dict({ Subtype: name("Image") }) });

    expect(graysOf(page)).toEqual([1]);

    const broken = extractImages(
      pageOf("/E Do /A Do", {
        E: new PdfStream(dict({ Subtype: name("Image") }), new Uint8Array(0)),
      }),
    );

    expect(broken.map(image => image.width)).toEqual([0, 1]);
    expect(() => saveImage(broken[0])).toThrow("does not define the colors of an image");
  });

  describe("that are stencils", () => {
    const stencil = (): PdfStream =>
      new PdfStream(
        dict({ Subtype: name("Image"), Width: 8, Height: 1, ImageMask: true }),
        Uint8Array.of(0b00001111),
      );
    /** Red, green and blue of what each stencil draws */
    const colorsOf = (page: PdfPage): number[][] =>
      extractImages(page).map(image => readPngFile(saveImage(image)!.data).chunks.PLTE.slice(0, 3));
    const tint = [
      name("Separation"),
      name("Spot"),
      name("DeviceRGB"),
      dict({ FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0, 0.2, 1], N: 1 }),
    ];
    const resources = { ColorSpace: dict({ Spot: tint }) };

    it("have the color that the page draws them with", () => {
      const colors: [string, number[]][] = [
        ["", [0, 0, 0]],
        ["0.2 g", [51, 51, 51]],
        ["1 0 0.2 rg", [255, 0, 51]],
        ["0 1 0 0 k", [236, 0, 140]],
        ["/DeviceRGB cs 0 1 0 sc", [0, 255, 0]],
        ["/Spot cs 1 scn", [0, 51, 255]],
        ["/Spot cs 0 scn", [255, 255, 255]],
        // The first color of a space (8.6.8)
        ["1 0 0 rg /DeviceGray cs", [0, 0, 0]],
        ["/Spot cs", [0, 51, 255]],
        ["/DeviceCMYK cs", [33, 33, 33]],
        ["1 0 0 RG", [0, 0, 0]],
        ["0 0 1 rg q 1 0 0 rg Q", [0, 0, 255]],
      ];

      for (const [content, color] of colors) {
        expect([
          content,
          colorsOf(pageOf(`${content} /S Do`, { S: stencil() }, resources)),
        ]).toEqual([content, [color]]);
      }
    });

    it("have the color from outside of a form, and inside of the content", () => {
      const form = new PdfStream(dict({ Subtype: name("Form") }), bytesOf("/S Do 0 1 0 rg /S Do"));
      const page = pageOf("1 0 0 rg /F Do /S Do BI /W 8 /H 1 /IM true ID \x0f EI", {
        F: form,
        S: stencil(),
      });

      expect(colorsOf(page)).toEqual([
        [255, 0, 0],
        [0, 255, 0],
        [255, 0, 0],
        [255, 0, 0],
      ]);
    });

    it("have the profile that says what the color means", () => {
      const profile = new PdfStream(dict({ N: 3 }), Uint8Array.from(makeProfile("RGB ")));
      const page = pageOf(
        "/Exact cs 1 0 0 sc /S Do",
        { S: stencil() },
        { ColorSpace: dict({ Exact: [name("ICCBased"), profile] }) },
      );
      const { chunks } = readPngFile(saveImage(extractImages(page)[0])!.data);

      expect(chunks.PLTE.slice(0, 3)).toEqual([255, 0, 0]);
      expect(chunks.iCCP).toBeDefined();
      expect(
        readPngFile(saveImage(extractImages(page)[0], { attachColorProfile: false })!.data).chunks
          .iCCP,
      ).toBeUndefined();
    });

    it("are black if nobody knows the color", () => {
      const errors: string[] = [];
      const page = pageOf("/Lost cs 1 scn /S Do", { S: stencil() }, resources, {
        onError: error => errors.push(error.message),
      });

      expect(colorsOf(page)).toEqual([[0, 0, 0]]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("does not define the colors of an image: Lost");
    });
  });

  describe("in patterns", () => {
    /** A pattern with a tile of 10 by 10 that has the image `A` in its bottom left quarter */
    const tile = (entries: DictEntries = {}, content = "5 0 0 5 0 0 cm /A Do"): PdfStream =>
      new PdfStream(
        dict({
          PatternType: 1,
          PaintType: 1,
          BBox: [0, 0, 10, 10],
          XStep: 10,
          YStep: 10,
          Resources: dict({ XObject: dict({ A: pixel(1) }) }),
          ...entries,
        }),
        bytesOf(content),
      );
    const pageWith = (content: string, pattern = tile(), objects: DictEntries = {}): PdfPage =>
      pageOf(content, objects, { Pattern: dict({ P: pattern }) });
    const boxesOf = (page: PdfPage): number[][] =>
      extractImages(page).map(image => rounded(image.box));

    it("are found once for each shape, in the middle of it", () => {
      const page = pageWith(
        "/Pattern cs /P scn 20 20 50 50 re f 100 0 m 130 0 l 130 30 l 100 30 l b* 0 g 0 0 9 9 re f",
      );
      const images = extractImages(page);

      expect(boxesOf(page)).toEqual([
        [40, 55, 5, 5],
        [110, 85, 5, 5],
      ]);
      expect(saveImage(images[1])).toEqual(saveImage(images[0]));
    });

    it("are where the pattern puts them, and not the shape", () => {
      const pattern = tile({
        BBox: [30, 20, 80, 60],
        XStep: 50,
        YStep: -40,
        Matrix: [1, 0, 0, 1, 5, 0],
      });
      // As programs write a shape that a picture fills, which can be a little larger than the tile
      const page = pageWith("2 0 0 2 0 0 cm /Pattern cs /P scn 17 9.5 26 21 re f", pattern);

      expect(boxesOf(page)).toEqual([[5, 95, 5, 5]]);
      expect(boxesOf(pageWith("/Pattern cs /P scn 90 20 40 40 re f", pattern))).toEqual([
        [55, 95, 5, 5],
      ]);
    });

    // The pattern belongs to the form then (8.7.3.1)
    it("move together with the form that they are in", () => {
      const form = new PdfStream(
        dict({ Subtype: name("Form"), Matrix: [1, 0, 0, 1, 3, 0] }),
        bytesOf("1 0 0 1 9 9 cm /Pattern cs /P scn 0 0 5 5 re f"),
      );

      const content = "q 1 0 0 1 100 50 cm /F Do Q /Pattern cs /P scn 0 0 5 5 re f";

      expect(boxesOf(pageWith(content, tile(), { F: form }))).toEqual([
        [113, 35, 5, 5],
        [0, 95, 5, 5],
      ]);
    });

    it("are in the part of the shape that can be seen", () => {
      const content = "/Pattern cs /P scn 21 21 7 7 re W n 0 0 200 100 re f";

      expect(boxesOf(pageWith(content))).toEqual([[20, 75, 5, 5]]);
      expect(boxesOf(pageWith(`q ${content} Q 0 0 200 100 re f`))).toEqual([[20, 75, 5, 5]]);
      // Only the first shape is an edge
      expect(
        boxesOf(pageWith(`0 0 60 60 re W n 0 0 1 1 re f /Pattern cs /P scn 41 41 5 5 re f`)),
      ).toEqual([[40, 55, 5, 5]]);
      // Nothing is in both areas
      expect(boxesOf(pageWith(`90 90 5 5 re W n ${content}`))).toEqual([]);
    });

    it("are in patterns that other patterns have", () => {
      const inner = tile();
      const outer = tile(
        {
          BBox: [0, 0, 100, 100],
          XStep: 100,
          YStep: 100,
          Resources: dict({ Pattern: dict({ Q: inner }) }),
        },
        "/Pattern cs /Q scn 0 0 100 100 re f",
      );

      expect(boxesOf(pageWith("/Pattern cs /P scn 21 21 7 7 re f", outer))).toEqual([
        [20, 75, 5, 5],
      ]);
    });

    it("are left out if nobody can see them", () => {
      for (const content of [
        "0 0 50 50 re S",
        "0 0 50 50 re n",
        "300 0 50 50 re f",
        "0 0 50 50 re 0 g f",
        "f",
      ]) {
        expect([content, boxesOf(pageWith(`/Pattern cs /P scn ${content}`))]).toEqual([
          content,
          [],
        ]);
      }

      const pdf = createPdf();
      const page = addPage(pdf, { size: { width: 200, height: 100 } });
      const hidden = addLayer(pdf, "Hidden", { visible: false });

      page.dict.set(
        "Resources",
        dict({ Pattern: dict({ P: tile() }), Properties: dict({ L: hidden.ref }) }),
      );
      page.dict.set(
        "Contents",
        new PdfStream(
          dict({}),
          bytesOf("/Pattern cs /P scn /OC /L BDC 0 0 50 50 re f EMC 100 0 50 50 re f"),
        ),
      );

      expect(boxesOf(page)).toEqual([[120, 75, 5, 5]]);
    });

    it("have the color of the pattern if they are stencils", () => {
      const draw = "BI /W 8 /H 1 /IM true ID \x0f EI";
      const colorOf = (content: string, entries: DictEntries, inner = draw) => {
        const page = pageOf(
          content,
          {},
          {
            ColorSpace: dict({ Any: [name("Pattern"), name("DeviceRGB")] }),
            Pattern: dict({ P: tile(entries, inner) }),
          },
        );

        return extractImages(page).map(image =>
          readPngFile(saveImage(image)!.data).chunks.PLTE.slice(0, 3),
        );
      };

      expect(colorOf("/Any cs 1 0 0 /P scn 0 0 9 9 re f", { PaintType: 2 })).toEqual([[255, 0, 0]]);
      expect(colorOf("/Any cs 1 0 0 /P scn 0 0 9 9 re f", {})).toEqual([[0, 0, 0]]);
      expect(colorOf("/Pattern cs /P scn 0 0 9 9 re f", {}, `0 0 1 rg ${draw}`)).toEqual([
        [0, 0, 255],
      ]);
    });

    // Ghostscript does this with letters that have more than one color
    it("are found behind stencils too, which are black then", () => {
      const page = pageWith(
        "/Pattern cs /P scn q 10 0 0 10 50 50 cm BI /W 8 /H 1 /IM true ID \x0f EI Q",
      );
      const [stencil, image] = extractImages(page);

      expect([rounded(stencil.box), rounded(image.box)]).toEqual([
        [50, 40, 10, 10],
        [50, 45, 5, 5],
      ]);
      expect(readPngFile(saveImage(stencil)!.data).chunks.PLTE).toEqual([0, 0, 0, 0, 0, 0]);
      // Other images have their own colors
      expect(graysOf(pageWith("/Pattern cs /P scn 9 0 0 9 0 0 cm /B Do"))).toEqual([2]);
    });

    it("do not stop anything if the pattern is damaged", () => {
      const fill = "/Pattern cs /P scn 0 0 50 50 re f";

      expect(boxesOf(pageWith(fill, tile({ BBox: null, XStep: 0, YStep: null })))).toEqual([
        [0, 95, 5, 5],
      ]);
      expect(boxesOf(pageWith(fill, tile({ XStep: null, YStep: 0 })))).toEqual([[20, 75, 5, 5]]);
      expect(boxesOf(pageWith(fill, tile({ Matrix: [0, 0, 0, 0, 0, 0] })))).toEqual([]);

      const own = tile({}, `/A Do ${fill}`);

      own.dict.dict("Resources")?.set("Pattern", dict({ P: own }));
      expect(extractImages(pageWith(fill, own)).length).toBeLessThan(100);
    });

    // A page reads only so much of them. Each shape counted again, and what came later was lost
    it("do not hide what comes after many shapes with a long pattern", () => {
      const form = new PdfStream(dict({ Subtype: name("Form") }), bytesOf("/B Do"));
      const page = pageWith(
        `/Pattern cs /P scn ${"0 0 50 50 re f ".repeat(100)} /F Do`,
        tile({}, " ".repeat(1 << 20)),
        { F: form },
      );

      expect(graysOf(page)).toEqual([2]);
    });
  });

  describe("that cannot be read", () => {
    const { NODE_ENV } = process.env;
    const { warn } = console;
    let warnings: string[] = [];

    beforeEach(() => {
      warnings = [];
      console.warn = (text: string) => warnings.push(text);
    });

    afterEach(() => {
      console.warn = warn;
      process.env.NODE_ENV = NODE_ENV;
    });

    /** A scan that Kradat cannot read, and an image with one as its opacity */
    const scansOf = (options?: CreatePdfOptions) => {
      const [scan, photo] = [pixel(1), pixel(2)];

      scan.dict.set("Filter", name("NextDecode"));
      photo.dict.set("SMask", scan);

      return pageOf("/S Do /P Do /A Do", { S: scan, P: photo }, {}, options);
    };
    const read = (page: PdfPage) =>
      extractImages(page).map(image => {
        const file = saveImage(image);

        return file && readPngFile(file.data).rows[0];
      });

    it("are an error during development", () => {
      process.env.NODE_ENV = "development";
      expect(() => read(scansOf())).toThrow("NextDecode");
      expect(warnings).toEqual([]);
    });

    it("do not stop anything in production, and give a warning once", () => {
      process.env.NODE_ENV = "production";

      const page = scansOf();

      expect(read(page)).toEqual([undefined, [2], [1]]);
      expect(read(page)).toEqual([undefined, [2], [1]]);
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain(
        "kradat: Kradat cannot read images with the compression NextDecode\n",
      );
    });

    it("only in part are a warning, also during development", () => {
      for (const mode of ["development", "production"]) {
        const cut = pixel(1);

        cut.dict.set("Width", 2);
        process.env.NODE_ENV = mode;
        warnings = [];

        const page = pageOf("/A Do", { A: cut });

        expect(read(page)).toEqual([[1, 0]]);
        expect(read(page)).toEqual([[1, 0]]);
        expect(warnings).toEqual([
          "kradat: An image in the PDF file ends too early\nThe file contains the rest of the image",
        ]);
      }
    });

    it("only in part are a warning, also during development", () => {
      for (const mode of ["development", "production"]) {
        const cut = pixel(1);

        cut.dict.set("Width", 2);
        process.env.NODE_ENV = mode;
        warnings = [];

        const page = pageOf("/A Do", { A: cut });

        expect(read(page)).toEqual([[1, 0]]);
        expect(read(page)).toEqual([[1, 0]]);
        expect(warnings).toEqual([
          "kradat: An image in the PDF file ends too early\nThe file contains the rest of the image",
        ]);
      }
    });

    it("go to the caller instead, wherever it runs", () => {
      for (const mode of ["development", "production"]) {
        process.env.NODE_ENV = mode;

        const seen: PdfError[] = [];

        expect(read(scansOf({ onError: error => seen.push(error) }))).toEqual([
          undefined,
          [2],
          [1],
        ]);
        expect(seen.map(({ code }) => code)).toEqual(["unsupported", "unsupported"]);
        expect(warnings).toEqual([]);
      }
    });
  });
});
