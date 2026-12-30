import { damaged } from "./errors";

/** How many bytes and changes are read. Noto Sans JP has 17,936 glyphs, and needs a twentieth of it */
const MAX_WORK = 1 << 27;

/**
 * Stops at fonts that are made to take forever. All glyphs can have the same long outline, and an
 * outline can call itself.
 */
export class WorkLimit {
  private left = MAX_WORK;

  /** Say before something is read how much it is. */
  spend(amount: number): void {
    this.left -= amount;

    if (this.left < 0) {
      throw damaged("it contains more data than a font can have");
    }
  }
}
