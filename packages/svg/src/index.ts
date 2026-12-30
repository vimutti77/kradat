import {
  type Box,
  type Canvas,
  type Color,
  drawGroup,
  type FontChoice,
  Matrix,
  PdfError,
  type Placement,
  reportError,
  reportWarning,
} from "kradat";
import { fitOf } from "kradat/internal";

import { Painter } from "./draw";
import { loadSvg, Svg } from "./svg-file";

export { loadSvg, type Svg } from "./svg-file";

export interface DrawSvgOptions extends Placement {
  /**
   * The font for texts. With several, each letter is written with the first one that has it.
   * Without it, that is one of the fonts that every PDF viewer has
   */
  font?: FontChoice | readonly FontChoice[];
  /** Fonts by the names that the file has for them, such as `{ Inter: regular, "Inter bold": bold }` */
  fonts?: Readonly<Record<string, FontChoice | readonly FontChoice[]>>;
  /** For `currentColor`, which many icons have. Defaults to black */
  color?: Color;
}

/**
 * Draw an SVG file. Without a size, it is as large as the file says, where 96 pixels are an inch.
 * Gives the box that it takes. A file that cannot be read is left out in production, as with
 * `drawImage()`. For parts that cannot be drawn, such as shadows, there is a warning.
 *
 * @param canvas A page, a stamp, or what `drawGroup()` gives
 * @param file The bytes of the file, the text in it, or what `loadSvg()` has given
 *
 * @example
 * drawSvg(page, logo, { x: 40, y: 40, width: 120 });
 */
export function drawSvg(
  canvas: Canvas,
  file: Svg | string | Uint8Array | ArrayBuffer,
  { font, fonts = {}, color = "#000", ...placement }: DrawSvgOptions,
): Box {
  const { x, y, rotate, opacity, blend, alt } = placement;
  const svg = file instanceof Svg ? file : load(canvas, file);

  if (!svg) {
    const { width, height } = placement;

    // The space for it stays as empty as it can be known
    return { x, y, width: width ?? height ?? 0, height: height ?? width ?? 0 };
  }

  const leftOut = new Map<string, string>();
  const fit = fitOf(canvas, placement.fit);
  const ratio = svg.width / svg.height;
  const width = placement.width ?? (placement.height ?? svg.height) * ratio;
  const height = placement.height ?? width / ratio;
  const [scaleX, scaleY] = [width / svg.width, height / svg.height];
  const scale = fit === "cover" ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const [right, down] = fit === "stretch" ? [scaleX, scaleY] : [scale, scale];
  const inner = { width: svg.width * right, height: svg.height * down };
  const box = {
    ...{ x: x + (width - inner.width) / 2, y: y + (height - inner.height) / 2 },
    ...inner,
  };

  // The group is turned around its corner, which is where the caller has put it
  drawGroup(
    canvas,
    {
      ...{ x, y, rotate, opacity, blend, alt },
      // Like other pictures, it says nothing to screen readers without words
      tag: placement.tag ?? (alt ? undefined : "Artifact"),
      clip: fit === "cover" ? { x: 0, y: 0, width, height } : undefined,
    },
    group => {
      const { size } = svg;
      const transform = Matrix.scale(box.width / size.width, box.height / size.height).then(
        Matrix.translate(box.x - x, box.y - y),
      );

      drawGroup(group, { transform }, () => {
        const painter = new Painter(
          canvas,
          svg,
          { color, fonts: { usual: font, named: fonts } },
          leftOut,
        );

        try {
          painter.drawRoot({ x: 0, y: 0, ...size });
        } catch (error) {
          if (!(error instanceof PdfError) || error.code !== "too-large") {
            throw error;
          }

          reportError(canvas, error, { outcome: ". It is drawn up to there" });
        }
      });
    },
  );

  if (leftOut.size > 0) {
    const parts = Array.from(leftOut, ([name, value]) => (value ? `${name} "${value}"` : name));

    reportWarning(
      canvas,
      new PdfError(
        "unsupported",
        `An SVG file has parts that cannot be drawn: ${parts.join(", ")}`,
      ),
      { outcome: ". It is drawn without them" },
    );
  }

  return fit === "cover" ? { x, y, width, height } : box;
}

/** Read a file. Many come from users, so one that is damaged is no reason to stop. */
function load(canvas: Canvas, file: string | Uint8Array | ArrayBuffer): Svg | undefined {
  try {
    return loadSvg(file);
  } catch (error) {
    if (!(error instanceof PdfError)) {
      throw error;
    }

    reportError(canvas, error, { outcome: ". The picture is left out" });

    return undefined;
  }
}
