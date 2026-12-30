import type { TextLinkStyle } from "../graphics/text-layout";
import type { PdfPlugin } from "../plugins/plugins";
import type { PdfError } from "../syntax/errors";
import { optionsOf, reporterOf } from "../syntax/options";
import { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName } from "../syntax/values";
import { DocumentContext } from "./context";
import { PdfDocument } from "./document";

export interface CreatePdfOptions {
  /**
   * Plugins from other packages, for writing systems and image formats. Without them, the document
   * only supports what Kradat supports by itself
   */
  plugins?: readonly PdfPlugin[];
  /**
   * Decides what happens after a mistake that Kradat can work around:
   *
   * - Letters that no font has, or that need a plugin
   * - Something that a standard such as PDF/A does not allow
   * - Tags in the wrong place
   * - Images that Kradat cannot read
   * - Links in comments
   *
   * Throw the error to stop. Otherwise, Kradat continues: it draws boxes or separate letters, the
   * file does not declare the standard, the tags stay where they are, the images have no file, and
   * the links are normal text.
   *
   * Without `onError`, Kradat throws the error if `NODE_ENV` is `development` or `test`, and gives
   * a warning otherwise.
   */
  onError?: (error: PdfError) => void;
  /**
   * Gets the warnings, for example to write them to a log. They are about results that you may not
   * expect, such as an effect of an SVG file that Kradat cannot draw. Without it, they go to the
   * console
   */
  onWarning?: (warning: PdfError) => void;
  /**
   * Whether the document has tags, which tell screen readers what each part of a page is, such as a
   * heading or a paragraph. See `tags`. Defaults to false
   */
  tagged?: boolean;
  /**
   * Whether everything that you draw on a document with tags gets a tag by itself. Text is then a
   * paragraph. Defaults to `true`. With `false`, screen readers skip everything that you draw
   * without a `tag`. A document without tags never gets any.
   */
  autoTag?: boolean;
  /**
   * The look of text with a `link`. Defaults to `auto`, which is blue and underlined. With `false`,
   * links look like other text. For your own look, use `{ color, underline, … }`. Each text, and
   * each part of it, can have another look.
   */
  linkStyle?: TextLinkStyle;
}

/** Create a new document without any pages */
export function createPdf(options: CreatePdfOptions = {}): PdfDocument {
  const { tagged, ...others } = optionsOf(options, reporterOf(options));
  const objects = ObjectStore.create();
  const catalog = new PdfDict({ Type: PdfName.of("Catalog") });

  objects.trailer.set("Root", objects.add(catalog));

  if (tagged) {
    catalog
      .set("MarkInfo", new PdfDict({ Marked: true }))
      .set("StructTreeRoot", objects.add(new PdfDict({ Type: PdfName.of("StructTreeRoot") })))
      // Screen readers say the title of the window first
      .set("ViewerPreferences", new PdfDict({ DisplayDocTitle: true }));
  }

  const pdf = new PdfDocument(new DocumentContext(objects, others));

  pdf.info.write({ Producer: "kradat", CreationDate: new Date() });

  return pdf;
}
