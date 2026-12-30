/**
 * What only the other packages of Kradat need, as `kradat/internal`. It is not in the documentation, and can
 * change at any time. So these packages ask for exactly the same version of `kradat` as their own.
 */

export { contentStreams, joinContent, pageResources } from "./document/page-content";
export type { PageEntry } from "./document/page-tree";
export {
  type ArchiveStandard,
  type CheckedDocument,
  claimStandards,
  type PdfStandard,
  type StandardCheck,
} from "./document/standards";
export { Binary, u16, u32 } from "./fonts/binary";
export {
  type CffDict,
  type CffOutlines,
  DictOp,
  type GlyphGroup,
  readDict,
  readIndex,
} from "./fonts/cff";
export { subsetCff } from "./fonts/cff-subset";
export { textOfName } from "./fonts/glyph-names";
export { type PdfFont, readFont, type ShownGlyph } from "./fonts/read-font";
export { writeTables } from "./fonts/sfnt";
export { writeToUnicode } from "./fonts/to-unicode";
export { TrueTypeFont } from "./fonts/truetype";
export { drawPicture } from "./graphics/draw-group";
export { boxFromArray, intersect, toPoint } from "./graphics/matrix";
export { type PathOutput, readPath } from "./graphics/path";
export { clearInterpolate, readContent } from "./graphics/read-content";
export { reporterIn } from "./graphics/report";
export { isStandardType, standardType } from "./graphics/tags";
export { checkPlace, fitOf } from "./graphics/values";
export { ByteBuffer } from "./syntax/bytes";
export { isDevelopment, needWord } from "./syntax/errors";
export { sha1, sha256, sha384, sha512 } from "./syntax/hashes";
export { visitNumberTree } from "./syntax/number-tree";
export { needKind, optionsOf, reporterOf, strictOptionsOf } from "./syntax/options";
export { deref, isName, toDict } from "./syntax/values";
