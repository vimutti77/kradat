/** Leaves room for a signature in a file, and puts it there (ISO 32000-1, 12.8.1). */

import type { PdfForm } from "../forms/form";
import type { PdfSignatureField } from "../forms/signature-field";
import { ascii, find } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import {
  deref,
  type DictEntries,
  PdfDict,
  PdfName,
  PdfString,
  type PdfValue,
} from "../syntax/values";
import type { WrittenFile } from "../syntax/writer";
import type { PdfPage } from "./page";

/** What may change in a document that is certified. */
export type AllowedChanges = "nothing" | "forms" | "comments";

export interface SignatureOptions {
  /**
   * The name of the field to sign. If there is none with the name, it is added, but cannot be
   * seen. Defaults to a new name.
   */
  field?: string;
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
  /**
   * Certify the document: say for all later versions of it which changes are allowed. Only the
   * first signature can do that. `forms` is filling in and signing, `comments` is that as well.
   * Without it, the signature does not say anything about changes
   */
  allowedChanges?: AllowedChanges;
}

/** Makes a signature from all bytes of a file but those of the signature itself. */
export type SignBytes = (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;

/** What this needs to know of the document */
export interface SignedDocument {
  objects: ObjectStore;
  form: PdfForm;
  pages: readonly PdfPage[];
  isSigned: boolean;
  /** Write the file, with the signature that is there now */
  write(): WrittenFile;
  /** Go on with the file */
  rebase(file: WrittenFile): void;
}

/** As wide as any position in a file that others can read (7.5.4) */
const PLACEHOLDER = 2 ** 31 - 1;

/** `/P` of who certifies a document (Table 254) */
const PERMISSIONS: Record<AllowedChanges, number> = { nothing: 1, forms: 2, comments: 3 };
const ALLOWED_CHANGES = ["nothing", "forms", "comments"] as const;

/** Bits of `/SigFlags`: there are signatures, and only additions are allowed (Table 219) */
const SIGNATURES_EXIST = 1;
const APPEND_ONLY = 2;

export async function saveSigned(
  document: SignedDocument,
  options: SignatureOptions,
  sign: SignBytes,
): Promise<Uint8Array<ArrayBuffer>> {
  const { objects } = document;
  const undo: Array<() => void> = [];

  try {
    const signature = prepare(document, options, undo);
    const file = document.write();
    const start = file.source.prefix.length;
    const entry = file.source.entries.get(objects.refOf(signature)?.num ?? 0);
    const from = start + (entry?.type === "plain" ? entry.pos : 0);
    const { bytes } = file;
    const rangeAt = find(bytes, ascii("/ByteRange["), from) + "/ByteRange[".length;
    const rangeEnd = bytes.indexOf(0x5d, rangeAt);
    const contentsAt = find(bytes, ascii("/Contents<"), rangeEnd) + "/Contents".length;
    const contentsEnd = contentsAt + options.size * 2 + 2;
    const range = [0, contentsAt, contentsEnd, bytes.length - contentsEnd];

    // What is changed while the signature is made is a change of the signed file
    objects.reserve(file.source);

    // The room for the numbers is larger than they are
    bytes.set(ascii(range.join(" ").padEnd(rangeEnd - rangeAt)), rangeAt);

    const data = new Uint8Array(range[1] + range[3]);

    data.set(bytes.subarray(0, contentsAt));
    data.set(bytes.subarray(contentsEnd), contentsAt);

    const made = await sign(data);

    if (made.length > options.size) {
      throw new PdfError(
        "too-large",
        `The signature has ${made.length} bytes, but there is only room for ${options.size}`,
      );
    }

    const contents = new Uint8Array(options.size);

    contents.set(made);

    for (const [i, byte] of contents.entries()) {
      bytes.set(ascii(byte.toString(16).padStart(2, "0")), contentsAt + 1 + i * 2);
    }

    // As it is in the file, so that nothing differs from it
    signature.set("ByteRange", range).set("Contents", new PdfString(contents, true));
    document.rebase(file);

    return bytes;
  } catch (error) {
    for (const step of undo.toReversed()) {
      step();
    }

    throw error;
  }
}

/** Put a signature into the document whose bytes are not known yet. */
function prepare(
  document: SignedDocument,
  options: SignatureOptions,
  undo: Array<() => void>,
): PdfDict {
  const { objects, form, pages } = document;
  const { catalog } = form.objects;
  const { allowedChanges } = options;

  checkPermission(document, options);

  const change = (dict: PdfDict | undefined, key: string, value: PdfValue): void => {
    const before = dict?.raw(key);

    undo.push(() => dict?.set(key, before));
    dict?.set(key, value);
  };

  if (!form.objects.dict) {
    undo.push(() => catalog?.delete("AcroForm"));
  }

  const field = fieldFor(form, pages, options.field, undo);
  const signature = new PdfDict({
    Type: PdfName.of("Sig"),
    // First, because they are looked for in the file, and texts could look the same
    ByteRange: [0, PLACEHOLDER, PLACEHOLDER, PLACEHOLDER],
    Contents: new PdfString(new Uint8Array(options.size), true),
    ...options.entries,
  });
  const ref = objects.add(signature);
  const dict = form.objects.require();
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
  { form, isSigned }: SignedDocument,
  { entries, allowedChanges }: SignatureOptions,
): void {
  if (allowedChanges !== undefined && isSigned) {
    throw new PdfError("invalid-use", "Only the first signature can certify a document");
  }

  const permission = certificationOf(form.objects.catalog);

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
  form: PdfForm,
  pages: readonly PdfPage[],
  wanted: string | undefined,
  undo: Array<() => void>,
): PdfSignatureField {
  const known = wanted === undefined ? undefined : form.get(wanted);

  if (known) {
    if (known.type !== "signature") {
      throw new PdfError(
        "invalid-use",
        `The field "${known.name}" is a ${known.type}, not a signature`,
      );
    }

    if (known.signature) {
      throw new PdfError("invalid-use", `The field "${known.name}" is signed already`);
    }

    return known;
  }

  if (pages.length === 0) {
    throw new PdfError("invalid-use", "A document without pages cannot be signed");
  }

  let name = wanted ?? "Signature1";

  for (let i = 2; wanted === undefined && form.has(name); i++) {
    name = `Signature${i}`;
  }

  const field = form.addSignatureField(name, { page: pages[0] });

  undo.push(() => field.remove());

  return field;
}
