import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfError } from "../syntax/errors";
import { fitInto, loadSvg } from "./svg-file";

const sizeOf = (attributes: string, css = ""): number[] => {
  const { width, height } = loadSvg(`<svg ${attributes}><style>${css}</style></svg>`);

  return [width, height];
};

describe("SVG files", () => {
  it("say how large they are, where 96 pixels are an inch", () => {
    expect(sizeOf('width="96" height="48px"')).toEqual([72, 36]);
    expect(sizeOf('width="2in" height="72pt"')).toEqual([144, 72]);
    expect(sizeOf('width="96" height="48"', "svg { width: 192px }")).toEqual([144, 36]);

    const { width } = loadSvg(
      '<svg width="96" height="48"><style type="text/less">svg { width: 192px }</style></svg>',
    );

    expect(width).toBe(72);
  });

  it("are as large as their area otherwise", () => {
    expect(sizeOf('viewBox="0 0 96 48"')).toEqual([72, 36]);
    expect(sizeOf('viewBox="0 0 96 48" width="100%" height="100%"')).toEqual([72, 36]);
    // The other side follows
    expect(sizeOf('viewBox="0 0 96 48" width="48"')).toEqual([36, 18]);
    expect(sizeOf('viewBox="0 0 96 48" height="96"')).toEqual([144, 72]);
    // As in browsers
    expect(sizeOf("")).toEqual([225, 112.5]);
    expect(sizeOf('width="0" height="-5" viewBox="0 0 0 0"')).toEqual([225, 112.5]);
  });

  it("are texts or bytes in several encodings", () => {
    const text = (encoding: string): string =>
      `<?xml version="1.0" encoding="${encoding}"?><svg id="é"/>`;
    const wide = Array.from(`\ufeff${text("UTF-16")}`, char => char.charCodeAt(0));
    const idOf = (file: string | Uint8Array | ArrayBuffer): string | undefined =>
      loadSvg(file).root.attributes.get("id");

    expect(idOf(text("utf-8"))).toBe("é");
    expect(idOf(new TextEncoder().encode(text("utf-8")))).toBe("é");
    expect(idOf(new TextEncoder().encode('<svg id="é"/>').buffer)).toBe("é");
    expect(idOf(new TextEncoder().encode(text("nonsense")))).toBe("é");
    expect(idOf(bytesOf(text("iso-8859-1")))).toBe("é");
    expect(idOf(Uint8Array.from(wide.flatMap(code => [code & 0xff, code >> 8])))).toBe("é");
    expect(idOf(Uint8Array.from(wide.flatMap(code => [code >> 8, code & 0xff])))).toBe("é");
  });

  it("have to be SVG files", () => {
    for (const file of ["", "Hello", "<html/>", "<!-- <svg/> -->", new Uint8Array(20)]) {
      let error: unknown;

      try {
        loadSvg(file);
      } catch (thrown) {
        error = thrown;
      }

      expect(error).toBeInstanceOf(PdfError);
      expect((error as PdfError).code).toBe("invalid-file");
    }

    expect(() => loadSvg(new Uint8Array([0x1f, 0x8b, 8, 0]))).toThrow("compressed");
  });

  it("have elements that others refer to", () => {
    const svg = loadSvg('<svg><g id="a"/><a id="b c"/><rect id="a"/></svg>');

    expect(svg.find("#a")?.name).toBe("g");
    expect(svg.find("url(#a)")?.name).toBe("g");
    expect(svg.find(" url( '#a' ) red")?.name).toBe("g");
    expect(svg.find('url("#b c")')?.name).toBe("a");
    expect(svg.find("a")).toBeUndefined();
    expect(svg.find("other.svg#a")).toBeUndefined();
    expect(svg.find(undefined)).toBeUndefined();
  });
});

describe("Areas", () => {
  const box = { x: 10, y: 10, width: 10, height: 20 };
  const area = { x: 100, y: 0, width: 40, height: 40 };
  const corners = (align?: string): number[] => {
    const { x, y, width, height } = fitInto(box, area, align).applyToBox(box);

    return [x, y, x + width, y + height];
  };

  it("are shown in others without changing their shape", () => {
    expect(corners()).toEqual([110, 0, 130, 40]);
    expect(corners("xMinYMin")).toEqual([100, 0, 120, 40]);
    expect(corners("xMaxYMid meet")).toEqual([120, 0, 140, 40]);
    expect(corners("nonsense")).toEqual([110, 0, 130, 40]);
  });

  it("can be cut off or stretched", () => {
    expect(corners("xMidYMin slice")).toEqual([100, 0, 140, 80]);
    expect(corners("xMidYMax slice")).toEqual([100, -40, 140, 40]);
    expect(corners("none")).toEqual([100, 0, 140, 40]);
  });
});
