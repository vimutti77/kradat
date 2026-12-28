import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { Canvas, type Drawable, type DrawingTarget } from "./canvas";
import { ContentWriter, Resources } from "./content";
import type { DrawingContext } from "./context";
import { Matrix } from "./matrix";

/**
 * A drawing to use as often as you like: a form XObject (ISO 32000-1, 8.10). It is in the file
 * only once.
 */
export class PdfStamp extends Canvas implements Drawable {
  readonly ref: PdfRef;
  private readonly stream: PdfStream;
  private readonly drawing: DrawingTarget;

  /** @internal */
  constructor(
    context: DrawingContext,
    readonly width: number,
    readonly height: number,
  ) {
    super(context);

    const resources = new PdfDict();

    this.drawing = { out: new ContentWriter(), resources: new Resources(resources) };
    this.stream = new PdfStream(
      new PdfDict({
        Type: PdfName.of("XObject"),
        Subtype: PdfName.of("Form"),
        BBox: [0, 0, width, height],
        Resources: resources,
      }),
      new Uint8Array(0),
    );
    this.ref = context.objects.add(this.stream);
    this.drawing.out.transform(new Matrix(1, 0, 0, -1, 0, height));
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
  write(): void {
    this.stream.setData(this.drawing.out.bytes);
  }

  protected target(): DrawingTarget {
    this.context.changed(this);

    return this.drawing;
  }
}
