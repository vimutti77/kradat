/** What the library needs to know about a font file, whatever its format. */

import type { Encoding } from "./encodings";
import type { FileMetrics } from "./metrics";

export interface FontFile {
  /** The name programs find the font by, such as "NotoSans-Bold" */
  readonly name: string;
  readonly glyphCount: number;
  readonly metrics: FileMetrics;
  /** The glyph for a character, or 0 if the font has none */
  glyphOf(codePoint: number): number;
  /** The glyph with a name, or 0 */
  glyphNamed(name: string): number;
  /** How far the glyph moves the text on, in thousandths of the font size */
  width(glyph: number): number;
  /** The text a glyph stands for, as far as the font knows */
  textOf(glyph: number): string | undefined;
  /** What the 256 codes of a simple font mean, if the file says it */
  readonly encoding?: Encoding | undefined;
}
