/** Gives something else than the bytes of a file to everything that takes a file. Callers have to hear what is wrong. */

import { describe, expect, it } from "bun:test";
import {
  addAttachment,
  addFileAnnotation,
  addPage,
  checkSignatures,
  createPdf,
  createSigner,
  decompressWoff2,
  drawImage,
  drawSvg,
  extendSignatures,
  extractFontAxes,
  extractStaticFont,
  loadFont,
  loadImage,
  loadP12,
  loadPdf,
  loadSvg,
  mergePdfs,
  parseCertificates,
  parseFdf,
  PdfError,
} from "kradat";
import { runInNewContext } from "node:vm";

import { readTypes } from "./public-types";

const AT = { x: 0, y: 0 };
const newPage = () => addPage(createPdf());

const CALLS: Record<string, (file: never) => unknown> = {
  addAttachment: data => addAttachment(createPdf(), { name: "a.txt", data }),
  addFileAnnotation: data => addFileAnnotation(newPage(), { name: "a.txt", data, ...AT }),
  checkSignatures: file => checkSignatures(file),
  createSigner: key => createSigner({ key, certificates: [] }),
  decompressWoff2: file => decompressWoff2(file),
  drawImage: image => drawImage(newPage(), { image, ...AT }),
  drawSvg: svg => drawSvg(newPage(), { svg, ...AT }),
  extendSignatures: file => extendSignatures(file, []),
  extractFontAxes: file => extractFontAxes(file),
  extractStaticFont: file => extractStaticFont(file, {}),
  loadFont: file => loadFont(file),
  loadImage: file => loadImage(file),
  loadP12: file => loadP12(file, ""),
  loadPdf: file => loadPdf(file),
  loadSvg: file => loadSvg(file),
  mergePdfs: file => mergePdfs([file]),
  parseCertificates: file => parseCertificates(file),
  parseFdf: file => parseFdf(file),
};
/** These take the text in a file as well */
const TEXTS = ["drawSvg", "loadSvg", "parseCertificates"];

const errorOf = async (call: (file: never) => unknown, file: unknown): Promise<unknown> => {
  try {
    return await call(file as never);
  } catch (error) {
    return error;
  }
};

describe("what takes a file", () => {
  it("is all of what is tried here", () => {
    const { functions, types } = readTypes();
    const takesBytes = (type: string): boolean =>
      type.includes("Uint8Array") && !type.includes("=>");

    expect(Object.keys(CALLS)).toEqual(
      [
        ...new Set(
          functions
            .filter(({ signature }) =>
              signature!.parameters.some(
                ({ type }) =>
                  takesBytes(type) ||
                  type
                    .split("&")
                    .flatMap(part => types.membersOf(part.trim()) ?? [])
                    .some(({ type }) => type !== undefined && takesBytes(type)),
              ),
            )
            .map(({ name }) => name),
        ),
      ].toSorted(),
    );
  });

  // `loadPdf("a.pdf")` said that the file is damaged
  for (const [name, call] of Object.entries(CALLS)) {
    it(`says for ${name}() that a name is no file`, async () => {
      const error = await errorOf(call, "folder/a.pdf");

      expect(error).toBeInstanceOf(PdfError);
      expect((error as PdfError).message).toContain("its name");
      // It can also be all of a file, or a key, which was in the message of `createSigner()`
      expect((error as PdfError).message).not.toContain("folder");
    });

    // An attachment was empty, and nobody heard of it
    it(`says for ${name}() that somebody has to wait for the file`, async () => {
      const error = await errorOf(call, Promise.resolve(new Uint8Array(1)));

      expect(error).toBeInstanceOf(PdfError);
      expect((error as PdfError).code).toBe("invalid-use");
      expect((error as PdfError).message).toContain("cannot be of the type Promise");
    });
  }

  it("says nothing of names if a text is another file", async () => {
    for (const name of TEXTS) {
      const error = await errorOf(CALLS[name], "<html>-----BEGIN PRIVATE KEY-----</html>");

      expect(error).toBeInstanceOf(PdfError);
      expect((error as PdfError).message).not.toContain("its name");
    }
  });

  it("tells what is given in its place", async () => {
    const messageOf = async (file: unknown) =>
      ((await errorOf(CALLS.loadPdf, file)) as PdfError).message.replace(/^.*cannot be /, "");

    expect(await messageOf(undefined)).toBe("undefined");
    expect(await messageOf(null)).toBe("null");
    expect(await messageOf({ type: "Buffer", data: [1] })).toBe("of the type Object");
    expect(await messageOf(new Blob())).toBe("of the type Blob");
    expect(await messageOf(5)).toBe("of the type Number");
  });

  it("can come from another window, or be a list of numbers", async () => {
    const file = [...new TextEncoder().encode("%PDF-1.7")];
    const bytes: unknown = runInNewContext(`Uint8Array.of(${file.join()})`);
    const buffer: unknown = runInNewContext(`Uint8Array.of(${file.join()}).buffer`);

    expect(bytes).not.toBeInstanceOf(Uint8Array);

    for (const given of [file, bytes, buffer, Uint8ClampedArray.from(file)]) {
      expect(((await errorOf(CALLS.loadPdf, given)) as PdfError).code).toBe("invalid-file");
    }
  });
});
