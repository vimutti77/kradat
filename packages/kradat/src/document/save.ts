import { PdfError } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { writeFile, writeUpdate, type WrittenFile } from "../syntax/writer";
import type { PdfDocument } from "./document";

export interface SavePdfOptions {
  /**
   * Add the changes at the end of the original file, which stays as it is. This is fast, and keeps
   * signatures valid. With `false`, Kradat writes a new file, and leaves out everything that the
   * document no longer uses.
   *
   * Defaults to true for documents with a signature, and to false for others.
   */
  incremental?: boolean;
  /**
   * Pack objects together, which makes the file much smaller. PDF 1.4 needs false. Defaults to
   * true, and to false for a file that declares PDF/A-1, which does not allow it
   */
  objectStreams?: boolean;
}

/** Get the document as the bytes of a file */
export function savePdf(pdf: PdfDocument, options: SavePdfOptions = {}): Uint8Array<ArrayBuffer> {
  options = optionsOf(options, pdf.context);

  const { incremental = isUpdated(pdf), objectStreams } = options;

  checkSigning(pdf);

  // There can be no other way, such as after `redact()`, and viewers show it to everybody. So it is no error
  if (!incremental && pdf.isSigned) {
    const message =
      "The signatures of the document are no longer valid, because the whole document is saved as a new file";

    pdf.context.warn(new PdfError("invalid-use", message), [message]);
  }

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

  if (pdf.list.isReordered) {
    pdf.nameNumberedPages?.(pdf);
    pdf.list.nowNumbered();
  }

  pdf.finishRemoval?.(pdf, incremental);

  if (!incremental) {
    pdf.list.tree.repair();
  }

  const needed = pdf.followStandards?.({ incremental, objectStreams });

  if (!incremental) {
    if (needed?.version) {
      pdf.catalog.delete("Version");
    }

    return writeFile(objects, {
      objectStreams: objectStreams ?? needed?.objectStreams,
      security,
      version: needed?.version ?? pdf.version,
    });
  }

  if (context.isCleaned) {
    throw new PdfError(
      "invalid-use",
      "What you removed is still in the original file, so save the whole document as a new file, without `incremental: true`",
    );
  }

  if (security !== objects.security) {
    throw new PdfError(
      "invalid-use",
      "The protection has changed, so save the whole document as a new file, without `incremental: true`",
    );
  }

  return writeUpdate(objects);
}
