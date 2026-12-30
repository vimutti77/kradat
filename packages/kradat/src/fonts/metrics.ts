/** Measures of a whole font, in thousandths of the font size. */
export interface FontMetrics {
  /** How far letters such as "h" reach above the baseline */
  readonly ascent: number;
  /** How far letters such as "g" reach below the baseline: a negative number */
  readonly descent: number;
  /** Extra space between two lines */
  readonly lineGap: number;
  /** How high capital letters such as "H" are */
  readonly capHeight: number;
  /** How high small letters such as "x" are */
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
