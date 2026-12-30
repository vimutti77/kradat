/** Finds the data of each block in the packets of a tile (annex B). */

import { type CodedBlock, type Piece, STYLE } from "./code-block";
import type { Progression, TileData } from "./codestream";
import { damaged } from "./errors";
import type { Band, Level, TileComponent } from "./tile";
import type { Area } from "./wavelet";

/** What was read of a block until now */
export interface Block extends CodedBlock {
  /** Its place in the band */
  left: number;
  top: number;
  pieces: Array<Piece & { limit: number }>;
  /** Of all pieces */
  passes: number;
  /** How many bits lengths have at least */
  lengthBits: number;
}

/** The blocks of a precinct in one band */
interface Field {
  band: Band;
  /** What the precinct has of the band */
  area: Area;
  /** The sizes of blocks, and the numbers of the first one from the beginning of the image */
  blockWidth: number;
  blockHeight: number;
  firstX: number;
  firstY: number;
  /** How many blocks there are in a row */
  across: number;
  blocks: Array<Block | undefined>;
  /** In which layer blocks begin, and how many of their first bits are all 0 */
  starts: TagTree;
  zeros: TagTree;
}

export interface Precinct {
  fields: Field[];
  /** How many layers were read */
  layers: number;
}

/** What damaged files can take. Each block of each packet is one step */
export class Budget {
  private left = 2 ** 26;

  take(steps: number): void {
    this.left -= steps;

    if (this.left < 0) {
      throw damaged("reading it would take too long");
    }
  }
}

/** The bits of the headers of packets. Behind 0xff, a byte has only seven of them (B.10.1) */
class HeaderBits {
  private current = 0;
  private left = 0;

  constructor(
    readonly data: Uint8Array,
    public at: number,
  ) {}

  bit(): number {
    if (this.left === 0) {
      if (this.at >= this.data.length) {
        throw damaged("it ends too early");
      }

      this.left = this.current === 0xff ? 7 : 8;
      this.current = this.data[this.at++];
    }

    this.left--;

    return (this.current >> this.left) & 1;
  }

  bits(count: number): number {
    let value = 0;

    for (let i = 0; i < count; i++) {
      value = value * 2 + this.bit();
    }

    return value;
  }

  /** Go to the next whole byte. */
  finish(): void {
    if (this.current === 0xff) {
      this.at++;
    }

    this.left = 0;
    this.current = 0;
  }

  /** Go behind a marker, if it is there. No other data can look like one. */
  skip(marker: number, length: number): void {
    if (this.data[this.at] === 0xff && this.data[this.at + 1] === marker) {
      this.at += length;
    }
  }
}

/** Numbers for a field of blocks. What four of them have in common is stored once (B.10.2). */
class TagTree {
  /** From the blocks to the only one that all have in common */
  private readonly levels: Array<{ width: number; low: Int32Array; isKnown: Uint8Array }> = [];

  constructor(width: number, height: number) {
    while (true) {
      const size = width * height;

      this.levels.push({ width, low: new Int32Array(size), isKnown: new Uint8Array(size) });

      if (size <= 1) {
        break;
      }

      width = Math.ceil(width / 2);
      height = Math.ceil(height / 2);
    }
  }

  /** Read until it is known whether a number is less than a limit. */
  isBelow(limit: number, x: number, y: number, bits: HeaderBits): boolean {
    let low = 0;
    let isKnown = 0;

    for (let i = this.levels.length - 1; i >= 0; i--) {
      const level = this.levels[i];
      const at = (y >> i) * level.width + (x >> i);

      low = Math.max(low, level.low[at]);
      isKnown = level.isKnown[at];

      while (low < limit && !isKnown) {
        if (bits.bit()) {
          isKnown = 1;
        } else {
          low++;
        }
      }

      level.low[at] = low;
      level.isKnown[at] = isKnown;
    }

    return isKnown === 1 && low < limit;
  }
}

/**
 * Read all packets of a tile. What is damaged ends it, with all that was read before.
 *
 * @returns Whether all of them are there
 */
export function readPackets(
  tile: TileData,
  area: Area,
  components: readonly TileComponent[],
  budget: Budget,
): boolean {
  const reader = new PacketReader(tile, budget);

  for (const progression of tile.progressions) {
    for (const [component, level, index, layer] of order(
      progression,
      tile.tile.layers,
      area,
      components,
      budget,
    )) {
      if (!reader.read(components[component], components[component].levels[level], index, layer)) {
        return false;
      }
    }
  }

  return true;
}

const commonDivisor = (a: number, b: number): number => (b === 0 ? a : commonDivisor(b, a % b));

type Packet = [component: number, level: number, precinct: number, layer: number];

/** The order of packets (B.12). */
function* order(
  progression: Progression,
  layerCount: number,
  area: Area,
  components: readonly TileComponent[],
  budget: Budget,
): Generator<Packet> {
  const { firstLevel, firstComponent } = progression;
  const endComponent = Math.min(progression.endComponent, components.length);
  const endLayer = Math.min(progression.endLayer, layerCount);
  const chosen = components.slice(firstComponent, endComponent);
  const endLevel = Math.min(
    progression.endLevel,
    Math.max(0, ...chosen.map(({ levels }) => levels.length)),
  );

  function* levelsOf(level: number): Generator<[component: number, level: Level]> {
    for (let component = firstComponent; component < endComponent; component++) {
      const found = components[component].levels[level];

      if (found) {
        yield [component, found];
      }
    }
  }

  function* precinctsOf(component: number, level: number, layer: number): Generator<Packet> {
    const { columns, rows } = components[component].levels[level].precincts;

    for (let precinct = 0; precinct < columns.count * rows.count; precinct++) {
      yield [component, level, precinct, layer];
    }
  }

  function* layersOf(component: number, level: number, precinct: number): Generator<Packet> {
    for (let layer = 0; layer < endLayer; layer++) {
      yield [component, level, precinct, layer];
    }
  }

  /** Go over the image, and find the precincts that begin at each place. */
  function* places(parts: ReadonlyArray<[component: number, level: number]>): Generator<Packet> {
    const levels = parts.map(([component, level]) => ({
      component,
      level,
      ...components[component].levels[level].precincts,
    }));
    // Colors can have fewer pixels than others, so the smallest step may not be a part of all
    const width = levels.reduce((all, { columns }) => commonDivisor(all, columns.step), 0);
    const height = levels.reduce((all, { rows }) => commonDivisor(all, rows.step), 0);

    if (levels.length === 0) {
      return;
    }

    for (let y = area.top; y < area.bottom; y = (Math.floor(y / height) + 1) * height) {
      const found = levels.map(({ rows }) => rows.numberAt(y));

      if (found.every(row => row === undefined)) {
        budget.take(1);
        continue;
      }

      for (let x = area.left; x < area.right; x = (Math.floor(x / width) + 1) * width) {
        budget.take(1);

        for (const [i, { component, level, columns }] of levels.entries()) {
          const row = found[i];
          const column = row === undefined ? undefined : columns.numberAt(x);

          if (row !== undefined && column !== undefined) {
            yield* layersOf(component, level, row * columns.count + column);
          }
        }
      }
    }
  }

  const allLevels = Array.from(
    { length: Math.max(endLevel - firstLevel, 0) },
    (_, i) => firstLevel + i,
  );

  switch (progression.order) {
    case 0:
      for (let layer = 0; layer < endLayer; layer++) {
        for (const level of allLevels) {
          for (const [component] of levelsOf(level)) {
            yield* precinctsOf(component, level, layer);
          }
        }
      }

      break;
    case 1:
      for (const level of allLevels) {
        for (let layer = 0; layer < endLayer; layer++) {
          for (const [component] of levelsOf(level)) {
            yield* precinctsOf(component, level, layer);
          }
        }
      }

      break;
    case 2:
      for (const level of allLevels) {
        yield* places(Array.from(levelsOf(level), ([component]) => [component, level]));
      }

      break;
    case 3:
      yield* places(
        chosen.flatMap((_, i) =>
          allLevels
            .filter(level => components[firstComponent + i].levels[level])
            .map((level): [number, number] => [firstComponent + i, level]),
        ),
      );
      break;
    case 4:
      for (let component = firstComponent; component < endComponent; component++) {
        yield* places(
          allLevels
            .filter(level => components[component].levels[level])
            .map((level): [number, number] => [component, level]),
        );
      }

      break;
    default:
      throw damaged("the order of its data is unknown");
  }
}

class PacketReader {
  private readonly bits: HeaderBits;
  /** The same, but if all headers are together, they are somewhere else */
  private readonly body: HeaderBits;

  constructor(
    { data, headers }: TileData,
    private readonly budget: Budget,
  ) {
    this.body = new HeaderBits(data, 0);
    this.bits = headers ? new HeaderBits(headers, 0) : this.body;
  }

  /** @returns Whether there can be more */
  read(component: TileComponent, level: Level, index: number, layer: number): boolean {
    const { bits, body } = this;

    if (layer < (level.precincts.found.get(index)?.layers ?? 0)) {
      // Another order had it already
      return true;
    }

    if (bits.at >= bits.data.length) {
      return false;
    }

    const precinct = precinctAt(level, component, index, this.budget);

    precinct.layers = layer + 1;
    body.skip(0x91, 6);

    const parts = bits.bit() ? this.readHeader(precinct, component, layer) : [];

    bits.finish();
    bits.skip(0x92, 2);

    for (const { block, passes, limit, length } of parts) {
      let piece = block.pieces.at(-1);

      if (!piece || piece.passes === piece.limit) {
        piece = { passes: 0, limit, data: [] };
        block.pieces.push(piece);
      }

      piece.passes += passes;
      piece.data.push(body.data.subarray(body.at, body.at + length));
      body.at += length;
    }

    return body.at <= body.data.length;
  }

  private readHeader(precinct: Precinct, { style }: TileComponent, layer: number): Contribution[] {
    const { bits } = this;
    const parts: Contribution[] = [];

    for (const field of precinct.fields) {
      this.budget.take(field.blocks.length);

      for (let i = 0; i < field.blocks.length; i++) {
        const [x, y] = [i % field.across, Math.floor(i / field.across)];
        let block = field.blocks[i];

        if (block ? !bits.bit() : !field.starts.isBelow(layer + 1, x, y, bits)) {
          continue;
        }

        if (!block) {
          let zeros = 0;

          while (!field.zeros.isBelow(zeros + 1, x, y, bits)) {
            zeros++;

            if (zeros > 80) {
              throw damaged("a part of it has no data");
            }
          }

          block = blockAt(field, x, y, field.band.planes - zeros);
          field.blocks[i] = block;
        }

        let passes = readPassCount(bits);

        while (bits.bit()) {
          block.lengthBits++;
        }

        if (block.lengthBits > 32) {
          throw damaged("a part of it is too long");
        }

        // What the last piece still takes, and then the next ones
        const last = block.pieces.at(-1);
        let room = last ? last.limit - last.passes : 0;

        while (passes > 0) {
          const limit = passLimit(style.blockStyle, block.passes);
          const count = Math.min(passes, room || limit);
          const length = bits.bits(block.lengthBits + Math.floor(Math.log2(count)));

          parts.push({ block, passes: count, limit, length });
          block.passes += count;
          passes -= count;
          room = 0;
        }
      }
    }

    return parts;
  }
}

interface Contribution {
  block: Block;
  passes: number;
  /** How many passes a new piece can have */
  limit: number;
  length: number;
}

/** How many passes have their data together, from one of them on (table D.9). */
function passLimit(style: number, pass: number): number {
  if (style & STYLE.terminate) {
    return 1;
  }

  if (!(style & STYLE.bypass)) {
    return Infinity;
  }

  return pass < 10 ? 10 : (pass - 10) % 3 === 0 ? 2 : 1;
}

/** Table B.4 */
function readPassCount(bits: HeaderBits): number {
  if (!bits.bit()) {
    return 1;
  }

  if (!bits.bit()) {
    return 2;
  }

  let more = bits.bits(2);

  if (more < 3) {
    return 3 + more;
  }

  more = bits.bits(5);

  return more < 31 ? 6 + more : 37 + bits.bits(7);
}

/** The blocks at one place of the image, which are only made when there is data for them. */
function precinctAt(
  level: Level,
  { style }: TileComponent,
  index: number,
  budget: Budget,
): Precinct {
  const { precincts, bands } = level;
  let precinct = precincts.found.get(index);

  if (!precinct) {
    const { columns, rows, bandWidth, bandHeight } = precincts;
    const column = columns.first + (index % columns.count);
    const row = rows.first + Math.floor(index / columns.count);
    const [width, height] = [
      2 ** Math.min(style.blockWidth, bandWidth),
      2 ** Math.min(style.blockHeight, bandHeight),
    ];
    const fields = bands.map((band): Field => {
      const left = Math.max(column * 2 ** bandWidth, band.left);
      const top = Math.max(row * 2 ** bandHeight, band.top);
      const right = Math.min((column + 1) * 2 ** bandWidth, band.right);
      const bottom = Math.min((row + 1) * 2 ** bandHeight, band.bottom);
      const isEmpty = right <= left || bottom <= top;
      const [firstX, firstY] = [Math.floor(left / width), Math.floor(top / height)];
      const [countX, countY] = isEmpty
        ? [0, 0]
        : [Math.ceil(right / width) - firstX, Math.ceil(bottom / height) - firstY];

      budget.take(countX * countY);

      return {
        band,
        area: { left, top, right, bottom },
        blockWidth: width,
        blockHeight: height,
        firstX,
        firstY,
        across: countX,
        blocks: Array.from({ length: countX * countY }),
        starts: new TagTree(countX, countY),
        zeros: new TagTree(countX, countY),
      };
    });

    precinct = { fields, layers: 0 };
    precincts.found.set(index, precinct);
  }

  return precinct;
}

function blockAt(field: Field, x: number, y: number, planes: number): Block {
  const { area, blockWidth, blockHeight } = field;
  const [column, row] = [field.firstX + x, field.firstY + y];
  const left = Math.max(column * blockWidth, area.left);
  const top = Math.max(row * blockHeight, area.top);

  return {
    left,
    top,
    width: Math.min((column + 1) * blockWidth, area.right) - left,
    height: Math.min((row + 1) * blockHeight, area.bottom) - top,
    planes,
    pieces: [],
    passes: 0,
    lengthBits: 3,
  };
}
