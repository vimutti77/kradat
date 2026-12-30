import type { DocumentContext } from "../document/context";
import type { PdfDocument } from "../document/document";
import { reportValue } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { Canvas, type Drawable, type DrawingTarget, type PlacedLink } from "./canvas";
import { ContentWriter, findNoPlace, Resources } from "./content";
import { Matrix, toNumber } from "./matrix";

/**
 * Create a stamp: a drawing that you can use on many pages, such as a logo or a watermark.
 *
 * @param size The size of the stamp. `drawStamp()` can draw it larger or smaller
 */
export function createStamp(
  pdf: PdfDocument,
  size: {
    /** The width in points */
    width: number;
    /** The height in points */
    height: number;
  },
): PdfStamp {
  const { context } = pdf;
  const [width, height] = [size.width, size.height].map(toNumber);

  if (!(width > 0 && height > 0 && findNoPlace([width, height]) === undefined)) {
    reportValue(context, `A stamp cannot be ${width} × ${height}`, ". The stamp is empty");

    return new PdfStamp(context, 0, 0);
  }

  return new PdfStamp(context, width, height);
}

/**
 * A drawing that you can use as often as you like: a form XObject (ISO 32000-1, 8.10). The file
 * stores it only once.
 */
export class PdfStamp extends Canvas implements Drawable {
  declare protected readonly kind: "stamp";
  /** The reference to the raw object of the stamp */
  readonly ref: PdfRef;
  private readonly stream: PdfStream;
  private drawing: DrawingTarget;
  /** What the object had when it was written for the last time */
  private written: Uint8Array = new Uint8Array(0);
  /** The links of its text, and what adds them to each place where it is drawn */
  private readonly links: PlacedLink[] = [];
  private readonly places: Array<(link: PlacedLink) => void> = [];

  /**
   * @internal
   * @param isLook Whether it is what a comment or a field looks like, and is on no page itself
   */
  constructor(
    context: DocumentContext,
    readonly width: number,
    readonly height: number,
    private readonly isLook = false,
  ) {
    super(context);

    const resources = new PdfDict();

    // Forms have y going up too
    const matrix = new Matrix(1, 0, 0, -1, 0, height);

    this.drawing = { out: new ContentWriter(), resources: new Resources(resources), matrix };
    this.stream = new PdfStream(
      new PdfDict({
        Type: PdfName.of("XObject"),
        Subtype: PdfName.of("Form"),
        BBox: [0, 0, width, height],
        Resources: resources,
      }),
      this.written,
    );
    this.ref = context.objects.add(this.stream);
    this.drawing.out.transform(matrix);
  }

  /** @internal */
  get dict(): PdfDict {
    return this.stream.dict;
  }

  /** @internal */
  get toUnit(): Matrix {
    return new Matrix(1 / this.width, 0, 0, -1 / this.height, 0, 1);
  }

  /** @internal */
  addTextLink(link: PlacedLink): void {
    if (this.isLook) {
      reportValue(
        this.context,
        "Text in comments and form fields cannot have links",
        ". Kradat writes the text without them",
      );

      return;
    }

    this.links.push(link);
    this.places.forEach(place => place(link));
  }

  /** @internal */
  forEachLink(place: (link: PlacedLink) => void): void {
    this.links.forEach(place);
    // What is drawn on it from now on is there as well
    this.places.push(place);
  }

  /** @internal */
  write(): void {
    this.written = this.drawing.out.bytes;
    this.stream.setData(this.written);
  }

  /** @internal */
  target(): DrawingTarget {
    const { dict, data } = this.stream;
    const resources = dict.dict("Resources") ?? new PdfDict();

    // Something was taken out of it, and must not come back. Or the file was saved, which packs the data
    if (data !== this.written || resources !== this.drawing.resources.dict) {
      this.drawing = {
        ...this.drawing,
        out: new ContentWriter().raw(decodeStream(this.stream).data),
        resources: new Resources(resources),
      };
    }

    this.context.changed(this);

    return this.drawing;
  }
}
