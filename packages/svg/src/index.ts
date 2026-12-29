import { type Box, type Canvas, type Color, type FontChoice, Matrix, type Placement } from "kradat";

import { Painter } from "./draw";
import { Svg } from "./svg-file";

export { Svg } from "./svg-file";

export interface SvgOptions extends Placement {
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
 * Gives the box that it takes.
 *
 * @param canvas A page, a stamp, or what `drawGroup()` gives
 * @param file The bytes of the file, the text in it, or what `Svg.load()` has given
 *
 * @example
 * drawSvg(page, logo, { x: 40, y: 40, width: 120 });
 */
export function drawSvg(
  canvas: Canvas,
  file: Svg | string | Uint8Array | ArrayBuffer,
  { font, fonts = {}, color = "#000", ...placement }: SvgOptions,
): Box {
  const svg = file instanceof Svg ? file : Svg.load(file);
  const { x, y, rotate, opacity, blend, alt, fit = "contain" } = placement;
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
  canvas.drawGroup(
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

      group.drawGroup({ transform }, () => {
        new Painter(canvas, svg, { color, fonts: { usual: font, named: fonts } }).drawRoot({
          ...{ x: 0, y: 0 },
          ...size,
        });
      });
    },
  );

  return fit === "cover" ? { x, y, width, height } : box;
}
