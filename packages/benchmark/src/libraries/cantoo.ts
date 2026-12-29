import fontkit from "@cantoo/fontkit";
import * as lib from "@cantoo/pdf-lib";
import type originalFontkit from "@pdf-lib/fontkit";
import type * as PdfLib from "pdf-lib";

import { libraryOf } from "./pdf-lib-api";
import { type Library, PASSWORD } from "./tasks";

// TypeScript compares the private members of classes, and those are not the same
const shared = libraryOf(
  "@cantoo/pdf-lib",
  lib as unknown as typeof PdfLib,
  fontkit as unknown as typeof originalFontkit,
);

export const cantoo: Library = {
  ...shared,
  tasks: files => ({
    ...shared.tasks(files),
    "Open 10 pages with a password": async () => {
      const pdf = await lib.PDFDocument.load(files.secret(), {
        password: PASSWORD,
        parseSpeed: lib.ParseSpeeds.Fastest,
      });

      return pdf.getPage(9).getWidth();
    },
  }),
};
