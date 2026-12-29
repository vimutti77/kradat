import fontkit from "@pdf-lib/fontkit";
import * as lib from "pdf-lib";

import { libraryOf } from "./pdf-lib-api";

export const pdfLib = libraryOf("pdf-lib", lib, fontkit);
