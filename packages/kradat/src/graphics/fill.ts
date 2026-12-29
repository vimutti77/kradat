/** What content fills shapes and stencils with (ISO 32000-1, 8.6.8). */

import { type PdfDict, PdfName, type PdfValue } from "../syntax/values";
import { readColorSpace, type Rgb } from "./color-space";

/** A color as the content chooses it. What it looks like is only found out when somebody asks. */
export interface Fill {
  /** Undefined until the content chooses one */
  readonly space?: PdfValue;
  /** Empty for the first color of the space */
  readonly color: readonly number[];
  /** What takes the place of a color */
  readonly pattern?: PdfValue;
  /** What has the names of spaces */
  readonly resources?: PdfDict;
}

/** A color to draw with, from 0 to 1 */
export interface Ink {
  readonly color: Rgb;
  /** What its numbers mean exactly */
  readonly profile?: Uint8Array;
}

export const BLACK: Fill = { color: [] };

/** The operators that choose a space together with a color */
const DEVICE_SPACES: Record<string, PdfName> = {
  g: PdfName.of("DeviceGray"),
  rg: PdfName.of("DeviceRGB"),
  k: PdfName.of("DeviceCMYK"),
};

/** What follows after one of the operators `g`, `rg`, `k`, `cs`, `sc` and `scn`. */
export function chooseFill(
  before: Fill,
  operator: string,
  operands: readonly PdfValue[],
  resources: PdfDict,
): Fill {
  if (operator === "cs") {
    return { space: operands[0], color: [], resources };
  }

  const color = operands.filter(value => typeof value === "number");
  const last = operands.at(-1);

  if (Object.hasOwn(DEVICE_SPACES, operator)) {
    return { space: DEVICE_SPACES[operator], color, resources };
  }

  return {
    ...before,
    color,
    pattern: last instanceof PdfName ? resources.dict("Pattern")?.get(last.text) : undefined,
  };
}

/** The color that a pattern without own colors gets from where it is used (8.7.3.3). */
export function fillOfPattern({ space, color, resources }: Fill): Fill {
  const name = space instanceof PdfName ? space.text : "";
  const target = resources?.dict("ColorSpace")?.array(name);

  return { space: target?.[1], color, resources };
}

/** What a color looks like. Black for patterns, which have more than one. */
export function inkOf({ space, color, pattern, resources }: Fill): Ink {
  if (space === undefined || pattern !== undefined) {
    return { color: [0, 0, 0] };
  }

  const target = readColorSpace(space, resources);
  const { components, initial = [], plain, profile } = target;
  const numbers = color.length > 0 ? color : initial;

  return {
    color: target.toRgb(Array.from({ length: components }, (_, index) => numbers[index] ?? 0)),
    // Files for pictures can only have those of red, green and blue
    profile: plain === "rgb" ? profile : undefined,
  };
}
