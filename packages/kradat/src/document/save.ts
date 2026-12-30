import { PdfError } from "../syntax/errors";
import { writeFile, writeUpdate, type WrittenFile } from "../syntax/writer";
import type { PdfDocument } from "./document";

export interface SavePdfOptions {
  /**
   * Write the changes behind the original file, which stays as it is. That is fast, and
   * signatures stay valid. Without it, everything is written anew, and what nothing
   * refers to is left out.
   *
   * Defaults to true for documents with a signature, and to false for others.
   */
  incremental?: boolean;
  /** Pack objects together, for much smaller files. Defaults to true. PDF 1.4 needs false */
  objectStreams?: boolean;
}

/** The document as a file. */
export function savePdf(pdf: PdfDocument, options: SavePdfOptions = {}): Uint8Array<ArrayBuffer> {
  const { incremental = isUpdated(pdf), objectStreams } = options;

  checkSigning(pdf);

  return writePdf(pdf, incremental, objectStreams).bytes;
}

/** Whether the document is saved with the changes behind the file if nobody says it */
export const isUpdated = (pdf: PdfDocument): boolean => pdf.isSigned && pdf.canSaveIncrementally;

/** Make sure that nobody is waiting for the file. */
export function checkSigning(pdf: PdfDocument): void {
  if (pdf.isSigning) {
    throw new PdfError("invalid-use", "The document is being signed. Wait until that is done");
  }
}

export function writePdf(
  pdf: PdfDocument,
  incremental: boolean,
  objectStreams?: boolean,
): WrittenFile {
  const { context, security } = pdf;
  const { objects } = context;

  context.finish();

  if (!incremental) {
    pdf.list.tree.repair();
  }

  const isFollowed = pdf.followStandards?.(incremental) ?? false;

  if (!incremental) {
    if (isFollowed) {
      pdf.catalog.delete("Version");
    }

    // PDF/A-2 and 3 are based on this version. Files that say 2.0 seldom use anything of it
    const version = isFollowed ? "1.7" : pdf.version;

    return writeFile(objects, { objectStreams, security, version });
  }

  if (context.isCleaned) {
    throw new PdfError(
      "invalid-use",
      "What was removed is still in the original file, so the whole document has to be written anew",
    );
  }

  if (security !== objects.security) {
    throw new PdfError(
      "invalid-use",
      "The protection has changed, so the whole document has to be written anew",
    );
  }

  return writeUpdate(objects);
}
