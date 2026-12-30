/** The metrics of a font, in thousandths of the font size */
export interface FontMetrics {
  /** The ascender: how far letters such as "h" reach above the baseline */
  readonly ascent: number;
  /** The descender: how far letters such as "g" reach below the baseline, as a negative number */
  readonly descent: number;
  /** The extra space between two lines */
  readonly lineGap: number;
  /** The height of capital letters such as "H" */
  readonly capHeight: number;
  /** The height of small letters such as "x" */
  readonly xHeight: number;
}

/** What PDF files say besides about a font (9.8), so that viewers can show another one that looks like it */
export interface FileMetrics extends FontMetrics {
  /** Left, bottom, right and top of all glyphs together */
  readonly bbox: readonly [number, number, number, number];
  /** Degrees, counterclockwise: negative for fonts that lean to the right */
  readonly italicAngle: number;
  /** Width of the vertical strokes */
  readonly stemV: number;
  /** Whether all letters have the same width */
  readonly fixedPitch: boolean;
}
