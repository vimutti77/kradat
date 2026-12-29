/** Measures of a whole font, in thousandths of the font size. */
export interface FontMetrics {
  /** How far letters such as "h" reach above the baseline */
  ascent: number;
  /** How far letters such as "g" reach below the baseline: a negative number */
  descent: number;
  /** Extra space between two lines */
  lineGap: number;
  /** How high capital letters such as "H" are */
  capHeight: number;
  /** How high small letters such as "x" are */
  xHeight: number;
  /** Left, bottom, right and top of all glyphs together */
  bbox: [number, number, number, number];
  /** Degrees, counterclockwise: negative for fonts that lean to the right */
  italicAngle: number;
  /** Width of the vertical strokes */
  stemV: number;
  /** Whether all letters have the same width */
  fixedPitch: boolean;
}
