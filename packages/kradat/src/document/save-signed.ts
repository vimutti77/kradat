/** Leaves room for a signature in a file, and puts it there (ISO 32000-1, 12.8.1). */

import { addSignatureField } from "../forms/add-field";
import { formOf } from "../forms/form";
import { getField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import type { PdfSignatureField } from "../forms/signature-field";
import { ascii, find } from "../syntax/bytes";
import { needWord, PdfError, whatIs } from "../syntax/errors";
import { needKind, strictOptionsOf } from "../syntax/options";
import {
  deref,
  type DictEntries,
  PdfDict,
  PdfName,
  PdfString,
  type PdfValue,
} from "../syntax/values";
import type { WrittenFile } from "../syntax/writer";
import type { PdfDocument } from "./document";
import { tellRefusedChanges } from "./refused-changes";
import { checkSigning, isUpdated, type SavePdfOptions, tellWhatIsLeft, writePdf } from "./save";

/** The changes that a certified document allows */
export type AllowedChanges = "nothing" | "forms" | "comments";

/** Makes a signature from all bytes of a file but those of the signature itself. */
export type SignBytes = (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;

/** What a signature is made of. */
export interface SignatureParts {
  /**
   * What the dictionary of the signature has (12.8.1), such as `Filter` and `SubFilter`, which say
   * how it is made
   */
  entries: DictEntries;
  /**
   * How many bytes the signature can have. The file gets that much room for it. If the signature is
   * larger, that is an error with the code `too-large`
   */
  size: number;
  /** Gets all bytes of the file but those of the signature itself, and gives the signature */
  sign: SignBytes;
}

export interface SaveSignedPdfOptions extends SavePdfOptions {
  /**
   * The name of the field to sign. If the document has no field with this name, Kradat adds one
   * that is not visible. Defaults to a new name.
   */
  field?: string;
  /**
   * Certify the document, which sets the changes that are allowed in all later versions. Only the
   * first signature can do this. `forms` allows filling in the form and signing, and `comments`
   * also allows comments. Without it, the signature does not say which changes are allowed
   */
  allowedChanges?: AllowedChanges;
}

/** As wide as any position in a file that others can read (7.5.4) */
const PLACEHOLDER = 2 ** 31 - 1;

/** `/P` of who certifies a document (Table 254) */
const PERMISSIONS: Record<AllowedChanges, number> = { nothing: 1, forms: 2, comments: 3 };
const ALLOWED_CHANGES = ["nothing", "forms", "comments"] as const;

/** Bits of `/SigFlags`: there are signatures, and only additions are allowed (Table 219) */
const SIGNATURES_EXIST = 1;
const APPEND_ONLY = 2;

/**
 * Save the document with a signature that you make yourself, from the bytes that you get. `sign()` does all of
 * that with a certificate. The document goes on from the signed file, so later changes and more signatures are
 * added behind it.
 */
export async function saveSignedPdf(
  pdf: PdfDocument,
  parts: SignatureParts,
  options: SaveSignedPdfOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  options = strictOptionsOf(options);

  checkSigning(pdf);

  const { entries, size, sign } = parts;

  needKind(entries, "object", "entries of a signature");
  needKind(sign, "function", "sign of a signature");

  if (!(Number.isInteger(size) && size > 0)) {
    throw new PdfError("invalid-use", `A signature cannot have ${whatIs(size)} bytes`);
  }

  const { objects } = pdf.context;
  const { incremental = isUpdated(pdf), objectStreams } = options;

  if (pdf.isSigned && !incremental) {
    throw new PdfError(
      "invalid-use",
      pdf.canSaveIncrementally
        ? "The document already has signatures, and a new file would make them invalid. Sign it without `incremental: false`"
        : "Kradat would have to save the whole document as a new file, which would make its signatures invalid",
    );
  }

  if (incremental) {
    tellWhatIsLeft(pdf);
  }

  const undo: Array<() => void> = [];

  pdf.isSigning = true;

  try {
    const signature = prepare(pdf, { ...parts, ...options }, undo);
    const file = writePdf(pdf, incremental, objectStreams);

    pdf.context.fonts.seal();

    if (incremental) {
      tellRefusedChanges(pdf, file.source);
    }

    const start = file.source.prefix.length;
    const entry = file.source.entries.get(objects.refOf(signature)?.num ?? 0);
    const from = start + (entry?.type === "plain" ? entry.pos : 0);
    const { bytes } = file;
    const rangeAt = find(bytes, ascii("/ByteRange["), from) + "/ByteRange[".length;
    const rangeEnd = bytes.indexOf(0x5d, rangeAt);
    const contentsAt = find(bytes, ascii("/Contents<"), rangeEnd) + "/Contents".length;
    const contentsEnd = contentsAt + size * 2 + 2;
    const range = [0, contentsAt, contentsEnd, bytes.length - contentsEnd];

    // What is changed while the signature is made is a change of the signed file
    objects.reserve(file.source);

    // The room for the numbers is larger than they are
    bytes.set(ascii(range.join(" ").padEnd(rangeEnd - rangeAt)), rangeAt);

    const data = new Uint8Array(range[1] + range[3]);

    data.set(bytes.subarray(0, contentsAt));
    data.set(bytes.subarray(contentsEnd), contentsAt);

    const made = await sign(data);

    if (made.length > size) {
      throw new PdfError(
        "too-large",
        `The signature has ${made.length} bytes, but there is only space for ${size}`,
      );
    }

    const contents = new Uint8Array(size);

    contents.set(made);

    for (const [i, byte] of contents.entries()) {
      bytes.set(ascii(byte.toString(16).padStart(2, "0")), contentsAt + 1 + i * 2);
    }

    // As it is in the file, so that nothing differs from it
    signature.set("ByteRange", range).set("Contents", new PdfString(contents, true));
    goOnFrom(pdf, file, incremental);

    return bytes;
  } catch (error) {
    for (const step of undo.toReversed()) {
      step();
    }

    throw error;
  } finally {
    pdf.isSigning = false;
  }
}

/** Go on with the file, so that what changes from now on comes behind it. */
function goOnFrom(pdf: PdfDocument, { source }: WrittenFile, incremental: boolean): void {
  const { context, security } = pdf;
  const { objects } = context;

  if (!incremental) {
    objects.leaveSource(source);
    context.leftInFile.clear();
  }

  objects.security = security;
  objects.trailer.set("ID", source.trailer.raw("ID"));
  objects.rebase(source);
  context.isCleaned = false;
  pdf.tellRefusedChanges = tellRefusedChanges;
}

/** Put a signature into the document whose bytes are not known yet. */
function prepare(
  pdf: PdfDocument,
  options: SignatureParts & SaveSignedPdfOptions,
  undo: Array<() => void>,
): PdfDict {
  const { context, catalog } = pdf;
  const { objects } = context;
  const form = formOf(context).objects;
  const { allowedChanges } = options;

  checkPermission(pdf, options);

  const change = (dict: PdfDict | undefined, key: string, value: PdfValue): void => {
    const before = dict?.raw(key);

    undo.push(() => dict?.set(key, before));
    dict?.set(key, value);
  };

  if (!form.dict) {
    undo.push(() => catalog.delete("AcroForm"));
  }

  const field = fieldFor(pdf, options.field, undo);
  const signature = new PdfDict({
    Type: PdfName.of("Sig"),
    // First, because they are looked for in the file, and texts could look the same
    ByteRange: [0, PLACEHOLDER, PLACEHOLDER, PLACEHOLDER],
    Contents: new PdfString(new Uint8Array(options.size), true),
    ...options.entries,
  });
  const ref = objects.add(signature);
  const dict = form.require();
  const references: PdfDict[] = [];
  const lock = field.dict.dict("Lock");

  change(field.dict, "V", ref);
  change(dict, "SigFlags", (dict.number("SigFlags") ?? 0) | SIGNATURES_EXIST | APPEND_ONLY);

  if (allowedChanges !== undefined) {
    references.push(reference("DocMDP", { P: PERMISSIONS[allowedChanges] }));
    change(catalog, "Perms", new PdfDict({ DocMDP: ref }));
  }

  if (lock) {
    // The field says which others can no longer be changed (12.8.2.4)
    references.push(
      reference("FieldMDP", { Action: lock.raw("Action"), Fields: lock.raw("Fields") }).set(
        "Data",
        objects.trailer.raw("Root"),
      ),
    );
  }

  if (references.length > 0) {
    signature.set("Reference", references);
  }

  return signature;
}

/** Which changes a signature allows (12.8.2) */
const reference = (method: string, params: DictEntries): PdfDict =>
  new PdfDict({
    Type: PdfName.of("SigRef"),
    TransformMethod: PdfName.of(method),
    TransformParams: new PdfDict({
      Type: PdfName.of("TransformParams"),
      ...params,
      V: PdfName.of("1.2"),
    }),
  });

function checkPermission(
  { catalog, isSigned }: PdfDocument,
  { entries, allowedChanges }: SignatureParts & SaveSignedPdfOptions,
): void {
  if (allowedChanges !== undefined) {
    // Without it, viewers would allow something else than the one who signs
    needWord(PERMISSIONS, allowedChanges, "`allowedChanges` of a signature");
  }

  if (allowedChanges !== undefined && isSigned) {
    throw new PdfError("invalid-use", "Only the first signature can certify a document");
  }

  const permission = certificationOf(catalog);

  // Timestamps do not count as changes (ISO 32000-2, 12.8.2.2.2)
  if (permission === "nothing" && entries.Type !== PdfName.of("DocTimeStamp")) {
    throw new PdfError("invalid-use", "The document is certified, and does not allow changes");
  }
}

/** Which changes the one who certified the document allows. Undefined if nobody did. */
export function certificationOf(catalog: PdfDict | undefined): AllowedChanges | undefined {
  const references = catalog?.dict("Perms")?.dict("DocMDP")?.array("Reference") ?? [];

  for (const item of references) {
    const dict = deref(item);

    if (dict instanceof PdfDict && dict.name("TransformMethod") === "DocMDP") {
      const permission = dict.dict("TransformParams")?.number("P") ?? PERMISSIONS.forms;

      return ALLOWED_CHANGES.find(changes => PERMISSIONS[changes] === permission);
    }
  }

  return undefined;
}

function fieldFor(
  pdf: PdfDocument,
  wanted: string | undefined,
  undo: Array<() => void>,
): PdfSignatureField {
  const known = wanted === undefined ? undefined : getField(pdf, wanted);

  if (known) {
    if (known.type !== "signature") {
      throw new PdfError(
        "invalid-use",
        `The field "${known.name}" is a ${known.type}, not a signature`,
      );
    }

    if (known.signature) {
      throw new PdfError("invalid-use", `The field "${known.name}" is already signed`);
    }

    return known;
  }

  const { pages } = pdf.list;

  if (pages.length === 0) {
    throw new PdfError("invalid-use", "A document without pages cannot be signed");
  }

  let name = wanted ?? "Signature1";

  for (let i = 2; wanted === undefined && getField(pdf, name); i++) {
    name = `Signature${i}`;
  }

  const field = addSignatureField(pdf, { name, page: pages[0] });

  undo.push(() => removeField(pdf, field));

  return field;
}
