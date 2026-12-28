/** The public API of kradat. */

export type { PdfInfo } from "./document/info";
export type { PdfPage, Rotation } from "./document/page";
export { inch, mm, type PageSize, type PageSizeName } from "./document/page-size";
export {
  type AddPageOptions,
  type AppendOptions,
  type LoadOptions,
  PDF,
  type Protection,
  type SaveOptions,
} from "./document/pdf";
export { type Box, Matrix, type Point } from "./graphics/matrix";
export { PdfError, type PdfErrorCode } from "./syntax/errors";
export { type DecodedStream, decodeStream } from "./syntax/filters";
export type { EncryptionAlgorithm, EncryptOptions, Permissions } from "./syntax/security";
export type { ObjectStore } from "./syntax/store";
export {
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
} from "./syntax/values";
