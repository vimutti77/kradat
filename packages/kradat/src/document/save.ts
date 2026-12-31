import { PdfError, reportValue } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { writeFile, writeUpdate, type WrittenFile } from "../syntax/writer";
import type { DocumentContext } from "./context";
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

/** Get the document as the bytes of a file. The document needs at least one page */
export function savePdf(pdf: PdfDocument, options: SavePdfOptions = {}): Uint8Array<ArrayBuffer> {
  options = optionsOf(options, pdf.context);

  const { incremental = isUpdated(pdf), objectStreams } = options;

  checkSigning(pdf);

  if (pdf.list.pages.length === 0) {
    reportValue(
      pdf.context,
      "The document has no pages. Add one with addPage()",
      ". Kradat writes the file, but most viewers cannot open it",
    );
  }

  // There can be no other way, such as after `redact()`, and viewers show it to everybody. So it is no error
  if (!incremental && pdf.isSigned) {
    const message =
      "The signatures of the document are no longer valid, because the whole document is saved as a new file";

    pdf.context.warn(new PdfError("invalid-use", message), [message]);
  }

  if (incremental) {
    tellWhatIsLeft(pdf);
  }

  const { bytes, source } = writePdf(pdf, incremental, objectStreams);

  if (incremental) {
    pdf.tellRefusedChanges?.(pdf, source);
  }

  return bytes;
}

/** Whether the document is saved with the changes behind the file if nobody says it */
export const isUpdated = (pdf: PdfDocument): boolean => pdf.isSigned && pdf.canSaveIncrementally;

/** Make sure that nobody is waiting for the file. */
export function checkSigning(pdf: PdfDocument): void {
  if (pdf.isSigning) {
    throw new PdfError("invalid-use", "The document is being signed. Wait until that is done");
  }
}

/**
 * Nobody who only sees the pages knows that the original file is still in front of the changes, with all that was
 * removed. The user of an app can remove a page because others must not read it.
 */
export function tellWhatIsLeft(pdf: PdfDocument): void {
  const { context, isSigned } = pdf;
  const parts = [...context.leftInFile].map(
    ([kind, { size }]) => `${size} ${kind}${size > 1 ? "s" : ""}`,
  );

  if (parts.length > 0) {
    const message = `What you removed is still in the file: ${parts.join(", ")}. To leave it out, save the document as a new file, with \`incremental: false\`${isSigned ? ". That makes its signatures invalid" : ""}`;

    context.warn(new PdfError("invalid-use", message), [message]);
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
