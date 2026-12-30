import type { TextLinkStyle } from "../graphics/text-layout";
import type { PdfPlugin } from "../plugins/plugins";
import type { PdfError } from "../syntax/errors";
import { optionsOf, reporterOf } from "../syntax/options";
import { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName } from "../syntax/values";
import { DocumentContext } from "./context";
import { PdfDocument } from "./document";

export interface CreatePdfOptions {
  /** What other packages add, such as writing systems and image formats. Without it, there is only what Kradat can do */
  plugins?: readonly PdfPlugin[];
  /**
   * Decides about what is not as you want it, but is no reason to stop for Kradat: letters that no
   * font has, or whose writing system needs a plugin, what a standard such as PDF/A does not allow,
   * tags in the wrong place, images that cannot be read, and links in comments. Throw the error to
   * stop. Otherwise, the letters are boxes, or without the rules of their writing system, the file
   * does not say that it follows the standard, the tags stay where they are, the images have no file,
   * and the links are only text.
   *
   * Without it, that is an error if `NODE_ENV` is `development` or `test`, and otherwise a warning.
   */
  onError?: (error: PdfError) => void;
  /**
   * Gets the warnings, such as to put them into a log: about what is no mistake, but can be different
   * from what you expect, such as an effect of an SVG file that Kradat cannot draw. Without it, they go
   * to the console
   */
  onWarning?: (warning: PdfError) => void;
  /**
   * Whether the document says what each part of a page is, such as a title or a paragraph, so that
   * screen readers can read it. See `tags`. Defaults to false
   */
  tagged?: boolean;
  /**
   * Whether what you draw on a document that has tags gets some too, also if you do not say which:
   * text is a paragraph then. Defaults to `true`. With `false`, screen readers leave out what you
   * draw without a `tag`. A document without tags stays without them.
   */
  autoTag?: boolean;
  /**
   * How text with a `link` looks. Defaults to `auto`, which is blue and underlined. With `false`, it
   * looks like any other text, and with `{ color, underline, … }` as you say. A text or a part of it
   * can say something else.
   */
  linkStyle?: TextLinkStyle;
}

/** Start a new document, without any page. */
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
