/** The parts that are used here of code that comes without types. */

declare module "pdfjs-dist/legacy/build/pdf.worker.mjs";

declare namespace PDFKit {
  interface Options {
    size?: "A4";
    margin?: number;
    autoFirstPage?: boolean;
    pdfVersion?: "1.7" | "1.7ext3";
    userPassword?: string;
  }
}

declare module "pdfkit/standard-fonts/Helvetica" {
  const Helvetica: object;

  export default Helvetica;
}

declare module "pdfkit" {
  export function registerStdFonts(...fonts: object[]): void;

  interface Place {
    width?: number;
    height?: number;
    lineGap?: number;
    lineBreak?: boolean;
  }

  export default class PDFDocument {
    constructor(options?: PDFKit.Options);
    on(event: "data", listener: (bytes: Uint8Array) => void): this;
    on(event: "end", listener: () => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    addPage(): this;
    font(font: string | Uint8Array): this;
    fontSize(size: number): this;
    text(text: string, x: number, y: number, options?: Place): this;
    rect(x: number, y: number, width: number, height: number): this;
    stroke(color: string): this;
    image(file: Uint8Array | ArrayBuffer, x: number, y: number, options?: Place): this;
    initForm(): this;
    formText(name: string, x: number, y: number, width: number, height: number): this;
    end(): void;
  }
}
