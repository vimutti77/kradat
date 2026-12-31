/** Images: JPEG and PNG files, and what plugins decode. */

import type {
  DecodedJpeg,
  DecodedPixels,
  FoundDecoder,
  ImageDecoder,
  PluginSet,
} from "../plugins/plugins";
import { plainBytes, sameBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { compressPixels, predictorParameters } from "./compress-pixels";
import { readJpeg } from "./jpeg";
import { Matrix } from "./matrix";
import { readPng } from "./png";

/** An image as a PDF file has it. */
export interface ImageData {
  width: number;
  height: number;
  /** Entries of its dictionary, and the data behind its filter */
  dict: PdfDict;
  data: Uint8Array;
  /** The opacity of each pixel, in one byte, or in a bit for the ones that are all or nothing */
  mask?: { bits: 1 | 8; data: Uint8Array };
  /** What its colors mean exactly: an ICC profile */
  profile?: Uint8Array;
  /** How to turn it, as the camera stored it: 1 to 8, as in Exif */
  orientation?: number;
  /** Pixels per inch, if the file says so */
  dpi?: number;
  /**
   * What pixels are missing. The file ends too early and is `cut`, or it is `damaged`. Or `perhaps` some are missing: only
   * somebody who reads the pixels of a JPEG file would know
   */
  missing?: "cut" | "damaged" | "perhaps";
}

/**
 * An image to draw. It does not belong to a document, so you can use it in as many documents as you
 * like.
 */
export class PdfImage {
  /** @internal */
  constructor(
    /** @internal */
    readonly image: ImageData,
  ) {}

  /** The width in pixels, as shown */
  get width(): number {
    return this.isTurned ? this.image.height : this.image.width;
  }

  /** The height in pixels, as shown */
  get height(): number {
    return this.isTurned ? this.image.width : this.image.height;
  }

  /**
   * The resolution in pixels per inch, according to the file. For a scan, this gives you the size
   * of the paper. Many programs write 72 into every file, so `drawImage()` does not use it.
   * Undefined if the file does not contain it, or if it differs between the two directions.
   */
  get dpi(): number | undefined {
    return this.image.dpi;
  }

  /** @internal From the square that PDF draws images into to the one that is shown */
  get toUnit(): Matrix {
    // Images have their first row at the top, where y is 1
    return new Matrix(1, 0, 0, -1, 0, 1).andThen(TURNS[(this.image.orientation ?? 1) - 1]);
  }

  private get isTurned(): boolean {
    return (this.image.orientation ?? 1) > 4;
  }
}

type KnownImages = WeakMap<Uint8Array | ArrayBuffer, PdfImage>;

/** Known images, so that drawing the same file again does not add it again */
const known: KnownImages = new WeakMap();
/** The same for each plugin, because another one, or the same one with other options, makes another image of a file */
const knownByDecoder = new WeakMap<ImageDecoder, KnownImages>();

/**
 * Load a JPEG or PNG file, to draw it with `drawImage()`. For other formats, pass the bytes to
 * `drawImage()`, which asks the plugins of the document.
 *
 * @param file The bytes of the file
 */
export const loadImage = (file: Uint8Array | ArrayBuffer): PdfImage => imageFrom(file);

/** Read an image, also one that only a plugin can decode. */
export function imageFrom(file: Uint8Array | ArrayBuffer, plugins?: PluginSet): PdfImage {
  const bytes = plainBytes(file);
  const read = readerOf(bytes);
  const found = read ? undefined : plugins?.decoderFor(bytes);
  let images = known;

  if (found) {
    images = knownByDecoder.get(found.decoder) ?? new WeakMap();
    knownByDecoder.set(found.decoder, images);
  }

  let image = images.get(file);

  if (!image) {
    image = new PdfImage(read ? read(bytes) : fromPlugin(found, plugins !== undefined));
    images.set(file, image);
  }

  return image;
}

/** Where the corners of an image go, for each orientation in Exif */
const TURNS = [
  new Matrix(1, 0, 0, 1, 0, 0),
  new Matrix(-1, 0, 0, 1, 1, 0),
  new Matrix(-1, 0, 0, -1, 1, 1),
  new Matrix(1, 0, 0, -1, 0, 1),
  new Matrix(0, 1, 1, 0, 0, 0),
  new Matrix(0, 1, -1, 0, 1, 0),
  new Matrix(0, -1, -1, 0, 1, 1),
  new Matrix(0, -1, 1, 0, 0, 1),
];

/** Pixels per inch from those for another length, if they are the same in both directions */
export function dpiOf(x: number, y: number, perInch: number): number | undefined {
  // Files with whole numbers for a meter mean 300, and not 299.9994
  const [dpi, other] = [x, y].map(value => Math.round(value * perInch * 10) / 10);

  return dpi === other && dpi > 0 && Number.isFinite(dpi) ? dpi : undefined;
}

/** What reads the formats that need no plugin. */
function readerOf(bytes: Uint8Array): ((file: Uint8Array) => ImageData) | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return readJpeg;
  }

  return bytes[0] === 0x89 && bytes[1] === 0x50 ? readPng : undefined;
}

function fromPlugin(found: FoundDecoder | undefined, hasPlugins: boolean): ImageData {
  if (!found) {
    throw new PdfError(
      "unsupported",
      hasPlugins
        ? "This is not an image in the format JPEG or PNG, and no plugin can read it"
        : "This is not an image in the format JPEG or PNG. drawImage() can draw other formats if the document has a plugin for them",
    );
  }

  const decoded = found.decode();
  const image = decoded.jpeg ? fromJpeg(decoded, found.name) : fromPixels(decoded);

  // A JPEG file can have both itself
  return {
    ...image,
    profile: decoded.colorProfile ?? image.profile,
    orientation: decoded.orientation ?? image.orientation,
  };
}

/** An image from a JPEG file, which cannot be transparent itself. */
function fromJpeg({ width, height, jpeg, alpha }: DecodedJpeg, plugin: string): ImageData {
  const image = readJpeg(jpeg);

  if (image.width !== width || image.height !== height) {
    throw new PdfError(
      "invalid-use",
      `The plugin ${plugin} returned a JPEG file of ${image.width} × ${image.height} pixels for an image of ` +
        `${width} × ${height} pixels`,
    );
  }

  return {
    ...image,
    mask: alpha?.some(value => value < 255) ? { bits: 8, data: alpha } : undefined,
  };
}

/** An image from its pixels, with the opacity apart if it matters. */
function fromPixels({ width, height, rgba }: DecodedPixels): ImageData {
  const count = width * height;
  const colors = new Uint8Array(count * 3);
  const alpha = new Uint8Array(count);
  let isOpaque = true;

  for (let i = 0; i < count; i++) {
    colors[i * 3] = rgba[i * 4];
    colors[i * 3 + 1] = rgba[i * 4 + 1];
    colors[i * 3 + 2] = rgba[i * 4 + 2];
    alpha[i] = rgba[i * 4 + 3];
    isOpaque &&= alpha[i] === 255;
  }

  return {
    width,
    height,
    dict: new PdfDict({
      ColorSpace: PdfName.of("DeviceRGB"),
      BitsPerComponent: 8,
      Filter: PdfName.of("FlateDecode"),
      DecodeParms: predictorParameters(width, 3, 8),
    }),
    data: compressPixels(colors, width, height, 24),
    mask: isOpaque ? undefined : { bits: 8, data: alpha },
  };
}

/** The images of a document. Each one is in it only once. */
export class DocumentImages {
  private readonly refs = new Map<PdfImage, PdfRef>();
  /** Most images of a document have the same profile */
  private readonly profiles: Array<{ data: Uint8Array; ref: PdfRef }> = [];

  constructor(private readonly objects: ObjectStore) {}

  get(image: PdfImage): PdfRef {
    let ref = this.refs.get(image);

    if (!ref) {
      ref = this.add(image.image);
      this.refs.set(image, ref);
    }

    return ref;
  }

  private add({ width, height, dict, data, mask, profile }: ImageData): PdfRef {
    const entries = dict
      .clone()
      .set("Type", PdfName.of("XObject"))
      .set("Subtype", PdfName.of("Image"))
      .set("Width", width)
      .set("Height", height);

    if (profile) {
      this.useProfile(entries, profile);
    }

    if (mask) {
      const maskDict = new PdfDict({
        Type: PdfName.of("XObject"),
        Subtype: PdfName.of("Image"),
        Width: width,
        Height: height,
        ColorSpace: PdfName.of("DeviceGray"),
        BitsPerComponent: mask.bits,
      });

      entries.set("SMask", this.objects.add(new PdfStream(maskDict, mask.data)));
    }

    return this.objects.add(new PdfStream(entries, data));
  }

  /** Name the profile in the place of a color space that depends on the device (8.6.5.5). */
  private useProfile(image: PdfDict, data: Uint8Array): void {
    const space = image.array("ColorSpace");
    const device = image.name("ColorSpace") ?? "DeviceRGB";
    const components = componentsOfProfile(data, device);

    if (!components) {
      return;
    }

    let known = this.profiles.find(profile => sameBytes(profile.data, data));

    if (!known) {
      const dict = new PdfDict({ N: components, Alternate: PdfName.of(device) });

      known = { data, ref: this.objects.add(new PdfStream(dict, data)) };
      this.profiles.push(known);
    }

    const profile = [PdfName.of("ICCBased"), known.ref];

    // The colors of a palette have it as their base
    image.set("ColorSpace", space ? [space[0], profile, ...space.slice(2)] : profile);
  }
}

/** What profiles call the colors of devices, and how many components they have */
const DEVICES: Record<string, readonly [kind: string, components: number]> = {
  DeviceGray: ["GRAY", 1],
  DeviceRGB: ["RGB ", 3],
  DeviceCMYK: ["CMYK", 4],
};

/**
 * How many components the colors of a profile have. Undefined if they are not those of the device, or
 * PDF files cannot have it.
 */
export function componentsOfProfile(data: Uint8Array, device = ""): number | undefined {
  const [kind, components] = DEVICES[device] ?? [];

  return kind && kindOfProfile(data) === kind ? components : undefined;
}

/** What colors a profile is for, such as `RGB `. Undefined if PDF files cannot have it (table 67). */
export function kindOfProfile(data: Uint8Array): string | undefined {
  const text = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));

  return text(36) === "acsp" && data[8] <= 4 && /^(?:scnr|mntr|prtr|spac)$/.test(text(12))
    ? text(16)
    : undefined;
}
