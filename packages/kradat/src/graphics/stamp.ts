import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { Canvas, type Drawable, type DrawingTarget, type PlacedLink } from "./canvas";
import { ContentWriter, Resources } from "./content";
import type { DrawingContext } from "./context";
import { Matrix } from "./matrix";

/**
 * A drawing to use as often as you like: a form XObject (ISO 32000-1, 8.10). It is in the file
 * only once.
 */
export class PdfStamp extends Canvas implements Drawable {
  /** The reference to its object */
  readonly ref: PdfRef;
  private readonly stream: PdfStream;
  private readonly drawing: DrawingTarget;
  /** The links of its text, and what adds them to each place where it is drawn */
  private readonly links: PlacedLink[] = [];
  private readonly places: Array<(link: PlacedLink) => void> = [];

  /**
   * @internal
   * @param isLook Whether it is what a comment or a field looks like, and is on no page itself
   */
  constructor(
    context: DrawingContext,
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
      new Uint8Array(0),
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

  /** @internal Draw something with a mark around it, so that programs can find and replace it. */
  drawMarked(tag: string, draw: () => void): void {
    this.target().out.value(PdfName.of(tag)).op("BMC");
    draw();
    this.target().out.op("EMC");
  }

  /** @internal */
  addTextLink(link: PlacedLink): void {
    if (this.isLook) {
      const message = "Text in comments and form fields cannot have links";

      this.context.report(
        new PdfError("invalid-use", message),
        [message],
        ". It is there without them",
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
    this.stream.setData(this.drawing.out.bytes);
  }

  protected target(): DrawingTarget {
    this.context.changed(this);

    return this.drawing;
  }
}
