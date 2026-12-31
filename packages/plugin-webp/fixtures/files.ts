/** Which files there are: what they show, and the options of the encoder. */

import type { PictureName } from "./picture";

/** Without a loss, all pixels have to be those of the picture */
export const LOSSLESS: Record<string, [picture: PictureName, options: Record<string, number>]> = {
  "lossless.webp": ["scene", { method: 6, quality: 100 }],
  "lossless-fast.webp": ["scene", { method: 0, quality: 0 }],
  "lossless-large.webp": ["large", { method: 6, quality: 100 }],
  "lossless-opacity.webp": ["opacity", { method: 4, exact: 1 }],
  "lossless-guessed.webp": ["guessed", { method: 6, quality: 100 }],
  "colors-2.webp": ["colors2", { method: 4, exact: 1 }],
  "colors-4.webp": ["colors4", { method: 4, exact: 1 }],
  "colors-16.webp": ["colors16", { method: 4, exact: 1 }],
  "colors-200.webp": ["colors200", { method: 4, exact: 1 }],
  "lossless-dot.webp": ["dot", { method: 4 }],
};

/** With a loss, `right/` has the pixels that the decoder of Google makes of the file */
export const LOSSY: Record<string, [picture: PictureName, options: Record<string, number>]> = {
  "lossy.webp": ["scene", { quality: 75 }],
  "lossy-coarse.webp": ["scene", { quality: 5, method: 6, filter_strength: 100 }],
  "lossy-fine.webp": ["scene", { quality: 100, method: 6 }],
  "lossy-simple-filter.webp": ["scene", { quality: 30, filter_type: 0, filter_strength: 80 }],
  "lossy-sharp.webp": ["scene", { quality: 30, filter_strength: 90, filter_sharpness: 5 }],
  "lossy-parts.webp": ["tall", { quality: 20, method: 0, partitions: 3 }],
  "lossy-opacity.webp": ["opacity", { quality: 75, alpha_filtering: 2 }],
  "lossy-dot.webp": ["dot", { quality: 75 }],
};
