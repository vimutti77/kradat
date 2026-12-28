/**
 * Calls HarfBuzz, which is written in C and compiled to WebAssembly.
 * https://harfbuzz.github.io/harfbuzz-hb-shape.html
 */

import type { FontFeatures, TextAround, TextDirection } from "kradat";

import { WASM } from "./wasm.generated";

/** A glyph as HarfBuzz gives it, in the units of the font */
export interface HarfBuzzGlyph {
  glyph: number;
  /** Where the characters that it belongs to start in the text */
  cluster: number;
  advance: number;
  x: number;
  y: number;
}

/** What is used of HarfBuzz. All pointers and handles are numbers */
interface Exports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors: () => void;
  malloc: (size: number) => number;
  free: (pointer: number) => void;
  hb_blob_create: (
    data: number,
    length: number,
    mode: number,
    userData: number,
    destroy: number,
  ) => number;
  hb_blob_destroy: (blob: number) => void;
  hb_face_create: (blob: number, index: number) => number;
  hb_face_destroy: (face: number) => void;
  hb_face_get_upem: (face: number) => number;
  hb_font_create: (face: number) => number;
  hb_font_destroy: (font: number) => void;
  hb_buffer_create: () => number;
  hb_buffer_clear_contents: (buffer: number) => void;
  hb_buffer_add_utf16: (
    buffer: number,
    text: number,
    textLength: number,
    start: number,
    length: number,
  ) => void;
  hb_buffer_set_direction: (buffer: number, direction: number) => void;
  hb_buffer_set_cluster_level: (buffer: number, level: number) => void;
  hb_buffer_guess_segment_properties: (buffer: number) => void;
  hb_buffer_get_length: (buffer: number) => number;
  hb_buffer_get_glyph_infos: (buffer: number, length: number) => number;
  hb_buffer_get_glyph_positions: (buffer: number, length: number) => number;
  hb_shape: (font: number, buffer: number, features: number, featureCount: number) => void;
}

const READ_ONLY = 1;
const DIRECTIONS: Record<TextDirection, number> = { ltr: 4, rtl: 5 };
/**
 * Whether signs belong to their letter, or know themselves what they stand for. Programs need the
 * latter to turn around text that goes from right to left
 */
const CLUSTERS: Record<TextDirection, number> = { ltr: 0, rtl: 1 };

/** The size of `hb_feature_t`, and of both structures for glyphs */
const FEATURE_SIZE = 16;
const GLYPH_SIZE = 20;
const TO_THE_END = 0xffffffff;

const PAGE_SIZE = 65536;

/** A font in the memory of HarfBuzz */
interface LoadedFont {
  font: number;
  unitsPerEm: number;
  /** Give its memory back */
  free: () => void;
}

/** Fonts are large. When there are more, the one that was not used for the longest time goes */
const MAX_FONTS = 16;

export class HarfBuzz {
  private readonly buffer: number;
  private readonly fonts = new Map<Uint8Array, LoadedFont>();

  private constructor(private readonly hb: Exports) {
    hb.__wasm_call_ctors();
    this.buffer = hb.hb_buffer_create();
  }

  static async start(): Promise<HarfBuzz> {
    const packed = Uint8Array.from(atob(WASM), char => char.charCodeAt(0));
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
    const wasm = await new Response(stream).arrayBuffer();
    const fail = () => {
      throw new Error("HarfBuzz has stopped");
    };
    const { instance } = await WebAssembly.instantiate(wasm, {
      env: {
        _abort_js: fail,
        _emscripten_runtime_keepalive_clear: () => undefined,
        _setitimer_js: () => 0,
        emscripten_resize_heap: (size: number) => {
          try {
            // As a number without a sign
            hb.memory.grow(Math.ceil(((size >>> 0) - hb.memory.buffer.byteLength) / PAGE_SIZE));

            return 1;
          } catch {
            return 0;
          }
        },
      },
      wasi_snapshot_preview1: { proc_exit: fail },
    });
    // Nothing in the file tells the types
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const hb = instance.exports as unknown as Exports;

    return new HarfBuzz(hb);
  }

  /** How many bytes it has taken. It never gives them back */
  get memorySize(): number {
    return this.hb.memory.buffer.byteLength;
  }

  unitsPerEm(font: Uint8Array): number {
    return this.load(font).unitsPerEm;
  }

  /** The glyphs for text of one writing system, in the order that they are drawn. */
  shape(
    file: Uint8Array,
    text: string,
    direction: TextDirection,
    features: FontFeatures,
    { before, after }: TextAround,
  ): HarfBuzzGlyph[] {
    const { hb, buffer } = this;
    const { font } = this.load(file);
    const all = before + text + after;
    const list = Object.entries(features).filter(([, value]) => value !== undefined);
    const textAt = this.allocate(all.length * 2);
    const featuresAt = this.allocate(list.length * FEATURE_SIZE);

    try {
      const view = new DataView(hb.memory.buffer);

      for (let i = 0; i < all.length; i++) {
        view.setUint16(textAt + i * 2, all.charCodeAt(i), true);
      }

      for (const [i, [name, isOn]] of list.entries()) {
        const at = featuresAt + i * FEATURE_SIZE;

        view.setUint32(at, tagOf(name), true);
        view.setUint32(at + 4, isOn ? 1 : 0, true);
        view.setUint32(at + 8, 0, true);
        view.setUint32(at + 12, TO_THE_END, true);
      }

      hb.hb_buffer_clear_contents(buffer);
      hb.hb_buffer_add_utf16(buffer, textAt, all.length, before.length, text.length);
      hb.hb_buffer_guess_segment_properties(buffer);
      hb.hb_buffer_set_direction(buffer, DIRECTIONS[direction]);
      hb.hb_buffer_set_cluster_level(buffer, CLUSTERS[direction]);
      hb.hb_shape(font, buffer, featuresAt, list.length);

      return this.readGlyphs(before.length);
    } finally {
      hb.free(textAt);
      hb.free(featuresAt);
    }
  }

  private readGlyphs(start: number): HarfBuzzGlyph[] {
    const { hb, buffer } = this;
    const count = hb.hb_buffer_get_length(buffer);
    const infos = hb.hb_buffer_get_glyph_infos(buffer, 0);
    const positions = hb.hb_buffer_get_glyph_positions(buffer, 0);
    // The memory can be another one after it has grown
    const view = new DataView(hb.memory.buffer);

    return Array.from({ length: count }, (_, i) => {
      const [info, position] = [infos + i * GLYPH_SIZE, positions + i * GLYPH_SIZE];

      return {
        glyph: view.getUint32(info, true),
        cluster: view.getUint32(info + 8, true) - start,
        advance: view.getInt32(position, true),
        x: view.getInt32(position + 8, true),
        y: view.getInt32(position + 12, true),
      };
    });
  }

  private load(file: Uint8Array): LoadedFont {
    const { hb, fonts } = this;
    let loaded = fonts.get(file);

    // The one that was used last is at the end
    fonts.delete(file);

    if (!loaded) {
      for (const [old, { free }] of fonts) {
        if (fonts.size < MAX_FONTS) {
          break;
        }

        free();
        fonts.delete(old);
      }

      const data = this.allocate(file.length);

      new Uint8Array(hb.memory.buffer).set(file, data);

      const blob = hb.hb_blob_create(data, file.length, READ_ONLY, 0, 0);
      const face = hb.hb_face_create(blob, 0);
      const font = hb.hb_font_create(face);

      loaded = {
        font,
        unitsPerEm: hb.hb_face_get_upem(face),
        free: () => {
          hb.hb_font_destroy(font);
          hb.hb_face_destroy(face);
          hb.hb_blob_destroy(blob);
          hb.free(data);
        },
      };
    }

    fonts.set(file, loaded);

    return loaded;
  }

  private allocate(size: number): number {
    const pointer = this.hb.malloc(size || 1);

    if (pointer === 0) {
      throw new RangeError("There is not enough memory for HarfBuzz");
    }

    return pointer;
  }
}

/** Four letters as one number. */
const tagOf = (name: string): number =>
  Array.from(name.padEnd(4).slice(0, 4)).reduce(
    (tag, letter) => ((tag << 8) | letter.charCodeAt(0)) >>> 0,
    0,
  );
