import type { Canvas, PictureOptions, Place } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawGroup, drawPicture } from "../graphics/draw-group";
import { type Box, Matrix, toPoint } from "../graphics/matrix";
import { reportError, reportWarning } from "../graphics/report";
import type { FontChoice } from "../graphics/text-layout";
import { checkPlace, fitOf } from "../graphics/values";
import { PdfError, type Reporter, reportValue, whatIs } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { isTooLarge, Painter, tellCut } from "./draw";
import { loadSvg, POINTS, Svg } from "./svg-file";

type NamedFonts = NonNullable<DrawSvgOptions["fonts"]>;

/** The fonts without what is none. `optionsOf()` is not for them: files can call a font as an option is called */
const namedFonts = (fonts: NamedFonts, reporter: Reporter): NamedFonts =>
  Object.fromEntries(
    Object.entries(fonts).filter(([name, font]: [string, unknown]) => {
      if (font === null || font === "") {
        reportValue(
          reporter,
          `The font "${name}" cannot be ${whatIs(font)}`,
          ". Kradat ignores it",
        );
      }

      return font !== null && font !== "" && font !== undefined;
    }),
  );

/** An SVG file, and where to draw it */
export interface PlacedSvg extends Place {
  /** The bytes of the file, its text, or a drawing from `loadSvg()` */
  svg: Svg | string | Uint8Array | ArrayBuffer;
}

export interface DrawSvgOptions extends PictureOptions {
  /**
   * The font for text. If you pass several fonts, Kradat writes each letter with the first font
   * that has it. Without it, Kradat uses one of the standard fonts
   */
  font?: FontChoice | readonly FontChoice[];
  /**
   * Fonts by the names that the file uses, such as `{ Inter: regular, "Inter bold": bold }`. Text
   * with any other font uses the option `font`, and so does all text without this option
   */
  fonts?: Readonly<Record<string, FontChoice | readonly FontChoice[]>>;
  /** The color for `currentColor`, which many icons use. Defaults to black */
  color?: Color;
}

/**
 * Draw an SVG file. Without a size, it has the size that the file defines, where 96 pixels are an
 * inch. Returns the box that it takes, before any `rotate`. If Kradat cannot read a file, it is left out in production,
 * as with `drawImage()`. For parts that Kradat cannot draw, such as shadows, there is a warning.
 *
 * @param canvas A page, a stamp, or the canvas of `drawGroup()`
 * @example
 * k.drawSvg(page, { svg: svgFile, x: 40, y: 40 }, { width: 120 });
 */
export function drawSvg(canvas: Canvas, svg: PlacedSvg, options: DrawSvgOptions = {}): Box {
  options = optionsOf(options, canvas.context);

  const { font, fonts = {}, color = "#000" } = options;

  checkPlace(canvas, svg);

  const { svg: source } = svg;
  const { x, y } = toPoint(svg);
  const { rotate, opacity, blend, alt, tag } = options;
  const file = source instanceof Svg ? source : load(canvas, source);

  if (!file) {
    const { width, height } = options;

    // The space for it stays as empty as it can be known
    return { x, y, width: width ?? height ?? 0, height: height ?? width ?? 0 };
  }

  tellCut(canvas, file);

  const leftOut = new Map<string, string>();
  const fit = fitOf(canvas, options.fit);
  const ratio = file.width / file.height;
  const width = options.width ?? (options.height ?? file.height) * ratio;
  const height = options.height ?? width / ratio;
  const [scaleX, scaleY] = [width / file.width, height / file.height];
  const scale = fit === "cover" ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const [right, down] = fit === "stretch" ? [scaleX, scaleY] : [scale, scale];
  const inner = { width: file.width * right, height: file.height * down };
  const box = {
    ...{ x: x + (width - inner.width) / 2, y: y + (height - inner.height) / 2 },
    ...inner,
  };

  // The group is turned around its corner, which is where the caller has put it
  drawPicture(
    canvas,
    {
      ...{ x, y, rotate, opacity, blend, alt, tag },
      clip: fit === "cover" ? { x: 0, y: 0, width, height } : undefined,
    },
    group => {
      const { size } = file;
      const transform = Matrix.scale(box.width / size.width, box.height / size.height).andThen(
        Matrix.translate(box.x - x, box.y - y),
      );

      drawGroup(group, { transform }, () => {
        const painter = new Painter(
          canvas,
          file,
          {
            color,
            fonts: { usual: font, named: namedFonts(fonts, canvas.context) },
            scale: Matrix.scale(box.width / size.width, box.height / size.height).andThen(
              Matrix.scale(1 / POINTS),
            ),
          },
          leftOut,
        );

        try {
          painter.drawRoot({ x: 0, y: 0, ...size });
        } catch (error) {
          if (!isTooLarge(error)) {
            throw error;
          }

          reportError(canvas, error, { outcome: ". Kradat draws the image up to there" });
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
        `An SVG file has parts that Kradat cannot draw: ${parts.join(", ")}`,
      ),
      { outcome: ". Kradat draws the image without them" },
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

    reportError(canvas, error, { outcome: ". Kradat leaves the image out" });

    return undefined;
  }
}
