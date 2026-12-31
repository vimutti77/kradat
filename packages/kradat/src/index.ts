/** The public API of kradat. */

export { addLink, type AddLinkOptions, type LinkOnPage } from "./annotations/add-link";
export type { AnnotationOptions } from "./annotations/add-annotation";
export {
  addFileAnnotation,
  addMarkup,
  addNote,
  addReply,
  addStampAnnotation,
  addTextBoxAnnotation,
  type AddFileAnnotationOptions,
  type AddMarkupOptions,
  type AddNoteOptions,
  type AddReplyOptions,
  type AddStampAnnotationOptions,
  type AddTextBoxAnnotationOptions,
  type PlacedFile,
  type PlacedNote,
} from "./annotations/add-comments";
export {
  addEllipseAnnotation,
  addInkAnnotation,
  addLineAnnotation,
  addPolygonAnnotation,
  addPolyLineAnnotation,
  addRectangleAnnotation,
  type LineAnnotationOptions,
  type LineEnd,
  type OutlineOptions,
  type ShapeAnnotationOptions,
} from "./annotations/add-shapes";
export {
  type AnnotationType,
  type AnyAnnotation,
  getAnnotations,
  type PdfAnnotation,
  type PdfLink,
  type PdfTextMarkup,
  removeAnnotation,
} from "./annotations/annotation";
export { type AnnotationChanges, updateAnnotation } from "./annotations/update-annotation";
export { flattenAnnotation, flattenAnnotations } from "./annotations/flatten-annotations";
export type {
  AddAttachmentOptions,
  NamedFile,
  PdfAttachment,
  Relationship,
} from "./annotations/attached-file";
export type { Destination, DestinationFit } from "./annotations/destination";
export type { MarkupStyle } from "./annotations/markup";
export type { LinkTarget } from "./annotations/target";
export type { AllowedChanges } from "./document/save-signed";
export { type AddedPages, addPagesFrom, type AddPagesFromOptions } from "./document/add-pages-from";
export {
  addAttachment,
  getAttachment,
  getAttachments,
  removeAttachment,
} from "./document/attachments";
export type { PdfInfo } from "./document/info";
export { type InfoChanges, updateInfo } from "./document/update-info";
export {
  getInfoEntry,
  type InfoEntry,
  getXmpProperties,
  setInfoEntry,
  updateXmpProperties,
} from "./document/info-entries";
export type { PropertySet, XmpValue } from "./document/xmp";
export { flattenLayers, type FlattenLayersOptions } from "./document/flatten-layers";
export {
  addLayer,
  getLayer,
  getLayers,
  type AddLayerOptions,
  type LayerChanges,
  type PdfLayer,
  updateLayer,
} from "./document/layers";
export { type AreaOnPage, redact, type RedactOptions } from "./document/redact";
export {
  addBookmark,
  type AddBookmarkOptions,
  type BookmarkChanges,
  getBookmarks,
  type PdfBookmark,
  removeBookmark,
  updateBookmark,
} from "./document/bookmarks";
export type { PdfPage, Rotation } from "./document/page";
export { type PageChanges, updatePage } from "./document/update-page";
export type { PageLabels, PageLabelStyle } from "./document/page-labels";
export { inch, mm, type PageSize, type PageSizeName } from "./document/page-size";
export type { PdfDocument, Protection } from "./document/document";
export { type PdfChanges, updatePdf } from "./document/update-pdf";
export { createPdf, type CreatePdfOptions } from "./document/create";
export { type LoadPdfOptions, loadPdf } from "./document/load";
export {
  extractPages,
  type ExtractPagesOptions,
  type MergePdfsOptions,
  mergePdfs,
} from "./document/merge";
export {
  addPage,
  type AddPageOptions,
  movePage,
  type PageMove,
  removePage,
} from "./document/pages";
export { drawPage, type PlacedPage } from "./document/draw-page";
export { flattenPdf } from "./document/flatten";
export { protectPdf, unprotectPdf } from "./document/protect";
export { savePdf, type SavePdfOptions } from "./document/save";
export type {
  ButtonAction,
  PrintAction,
  ResetFormAction,
  SubmitFormAction,
  SubmitFormat,
} from "./forms/button-action";
export { type FdfData, parseFdf } from "./forms/fdf";
export type { FieldAlign } from "./forms/field-text";
export type { FieldOption, PdfDropdown, PdfListBox } from "./forms/choice-fields";
export type { FieldPlace, FieldStyle, FieldValue, PdfField } from "./forms/field";
export type { AnyField } from "./forms/fields";
export {
  addButton,
  addCheckbox,
  addDropdown,
  addListBox,
  addRadioGroup,
  addSignatureField,
  addTextField,
} from "./forms/add-field";
export { type FieldChanges, type FieldType, updateField } from "./forms/update-field";
export {
  addFieldPlace,
  type AddFieldPlaceOptions,
  type NewFieldPlace,
  type NewRadioPlace,
} from "./forms/field-place";
export { fillForm, getFormValues } from "./forms/fill-form";
export { flattenField, flattenForm } from "./forms/flatten-form";
export { setFormFonts } from "./forms/form-fonts";
export {
  getButton,
  getCheckbox,
  getDropdown,
  getField,
  getFields,
  getListBox,
  getRadioGroup,
  getSignatureField,
  getTextField,
} from "./forms/get-fields";
export { removeField } from "./forms/remove-field";
export type {
  AddButtonOptions,
  AddCheckboxOptions,
  AddDropdownOptions,
  AddListBoxOptions,
  AddRadioGroupOptions,
  AddSignatureFieldOptions,
  AddTextFieldOptions,
  FieldOnPage,
  FieldOptions,
  NamedRadioGroup,
  PlacedChoiceField,
  PlacedField,
  RadioButton,
} from "./forms/new-field";
export type { PdfButton } from "./forms/push-button";
export type { PdfSignatureField } from "./forms/signature-field";
export type { PdfTextField } from "./forms/text-field";
export type { PdfCheckbox, PdfRadioGroup } from "./forms/toggle-fields";
export type { MarkStyle } from "./forms/marks";
export {
  findMissingLetters,
  type Font,
  type LoadFontOptions,
  getStandardFont,
  loadFont,
} from "./fonts/font";
export type { FontMetrics } from "./fonts/metrics";
export type { TextDirection } from "./fonts/bidi";
export type { FontFeatures, ShapedGlyph, TextAround, TextShaper } from "./fonts/shaping";
export type { StandardFontName } from "./fonts/standard-14";
export {
  extractStaticFont,
  type FontFileOptions,
  extractFontAxes,
} from "./fonts/variable/variable-font";
export type { AxisValues, FontAxis } from "./fonts/variable/variations";
export { decompressWoff2 } from "./fonts/woff2/woff2";
export type {
  Canvas,
  DrawGroupOptions,
  DrawLayoutOptions,
  DrawLineOptions,
  DrawOptions,
  DrawPathOptions,
  DrawRectangleOptions,
  Ellipse,
  Line,
  PictureOptions,
  Place,
  ShapeOptions,
  StrokeOptions,
} from "./graphics/canvas";
export type { Color } from "./graphics/color";
export type { BlendMode } from "./graphics/content";
export type { Gradient, GradientStop, LinearGradient, RadialGradient } from "./graphics/gradient";
export type { Pattern } from "./graphics/pattern";
export { loadImage, type PdfImage } from "./graphics/image";
export type { ImageFile, SaveImageOptions } from "./graphics/image-file";
export { type PageImage, extractImages } from "./graphics/page-image";
export { saveImage } from "./graphics/save-image";
export { type Box, Matrix, type Point } from "./graphics/matrix";
export { createStamp, type PdfStamp } from "./graphics/stamp";
export { drawGroup } from "./graphics/draw-group";
export { drawImage, drawStamp, type PlacedImage, type PlacedStamp } from "./graphics/draw-image";
export { drawEllipse, drawLine, drawPath, drawRectangle } from "./graphics/draw-shapes";
export {
  drawText,
  type DrawTextOptions,
  layoutText,
  type PlacedLayout,
  type PlacedText,
} from "./graphics/draw-text";
export { reportError, type ReportOptions, reportWarning } from "./graphics/report";
export {
  type CellStyle,
  drawTable,
  type TableCell,
  type TableColumn,
  type TableLayout,
  type TableLine,
  type TableLineStyle,
  type DrawTableOptions,
  type PlacedTable,
  type TableRest,
  type TableRow,
  type TableText,
} from "./graphics/table";
export {
  addTag,
  type ListNumbering,
  type PdfTag,
  type Tag,
  type TaggedOptions,
  type TagName,
  type TagDetails,
} from "./graphics/tags";
export type {
  FontChoice,
  TextLinkStyle,
  TextContent,
  TextFragment,
  TextLayout,
  TextLine,
  TextOptions,
  TextRun,
  TextStyle,
} from "./graphics/text-layout";
export type {
  DecodedImage,
  DecodedImageInfo,
  DecodedJpeg,
  DecodedPixels,
  ImageDecoder,
  PdfPlugin,
} from "./plugins/plugins";
export type { HashName } from "./signatures/web-crypto";
export type { SignatureAlgorithm } from "./signatures/algorithms";
export { type Certificate, isSameCertificate, parseCertificates } from "./signatures/certificate";
export {
  type CheckSignaturesOptions,
  checkSignatures,
  type SignatureCheck,
  type TimestampCheck,
} from "./signatures/check-signatures";
export type { LaterChange } from "./document/later-changes";
export {
  extendSignatures,
  type ExtendSignaturesOptions,
  type SignatureLevel,
  timestampPdf,
  type TimestampPdfOptions,
} from "./signatures/long-term";
export type { SendRequest } from "./signatures/online";
export { loadP12 } from "./signatures/p12";
export type { Revocation } from "./signatures/revocation";
export { sign, type SignOptions } from "./signatures/sign";
export type { SignatureProblem } from "./signatures/signed-data";
export { type CertifiedKey, createSigner, type Signer } from "./signatures/signer";
export type { TimestampSource } from "./signatures/timestamp";
export type { TrustProblem } from "./signatures/trust";
export { setTargetStandards, type StandardList } from "./standards/target-standards";
export { drawSvg, type DrawSvgOptions, type PlacedSvg } from "./svg/draw-svg";
export { loadSvg, type Svg } from "./svg/svg-file";
export { PdfError, type PdfErrorCode, type PdfErrorOptions } from "./syntax/errors";
export { type DecodedStream, decodeStream, type DecodeStreamOptions } from "./syntax/filters";
export type { EncryptionAlgorithm, ProtectPdfOptions, Permissions } from "./syntax/security";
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
export type { FindTextOptions } from "./text/find-text";
export {
  type Area,
  extractTextIn,
  type PageText,
  type PageTextLine,
  type PageTextSpan,
  type Quad,
  type TextMatch,
} from "./text/page-text";
export {
  findText,
  type PageMatch,
  extractText,
  type ExtractTextOptions,
} from "./text/extract-text";
