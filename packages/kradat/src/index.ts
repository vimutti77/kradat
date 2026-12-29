/** The public API of kradat. */

export { addLink, type LinkOptions, setLinkTarget } from "./annotations/add-link";
export type { AnnotationOptions } from "./annotations/add-annotation";
export {
  addFileAnnotation,
  addMarkup,
  addNote,
  addReply,
  addStampAnnotation,
  addTextBoxAnnotation,
  type FileAnnotationOptions,
  type MarkupOptions,
  type NoteOptions,
  type ReplyOptions,
  type StampAnnotationOptions,
  type TextBoxAnnotationOptions,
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
  type PolyLineAnnotationOptions,
  type ShapeAnnotationOptions,
} from "./annotations/add-shapes";
export {
  type AnnotationType,
  getAnnotations,
  type PdfAnnotation,
  type PdfLink,
  type PdfTextMarkup,
  removeAnnotation,
} from "./annotations/annotation";
export { flattenAnnotation, flattenAnnotations } from "./annotations/flatten-annotations";
export type { AttachOptions, PdfAttachment, Relationship } from "./annotations/attached-file";
export type { Destination, DestinationFit } from "./annotations/destination";
export type { MarkupStyle } from "./annotations/markup";
export type { LinkTarget } from "./annotations/target";
export {
  type AllowedChanges,
  saveSignedPdf,
  type SignatureOptions,
  type SignBytes,
} from "./document/save-signed";
export { type AddedPages, addPagesFrom, type AddPagesFromOptions } from "./document/add-pages-from";
export {
  addAttachment,
  getAttachment,
  getAttachments,
  removeAttachment,
} from "./document/attachments";
export type { PdfInfo } from "./document/info";
export {
  addXmp,
  getInfoEntry,
  readXmpProperties,
  setInfoEntry,
  setXmpProperties,
} from "./document/info-entries";
export {
  type ArchiveStandard,
  type CheckedDocument,
  claimStandards,
  type PdfStandard,
  type StandardCheck,
} from "./document/standards";
export type { PropertySet } from "./document/xmp";
export { flattenLayers, type FlattenLayersOptions } from "./document/flatten-layers";
export { addLayer, getLayer, getLayers, type LayerOptions, type PdfLayer } from "./document/layers";
export { type AreaOnPage, redact, type RedactOptions } from "./document/redact";
export {
  addBookmark,
  type BookmarkOptions,
  getBookmarks,
  type PdfBookmark,
  removeBookmark,
  setBookmark,
} from "./document/bookmarks";
export type { PdfPage, Rotation } from "./document/page";
export type { PageLabels, PageLabelStyle } from "./document/page-labels";
export { inch, mm, type PageSize, type PageSizeName } from "./document/page-size";
export type { PdfDocument, Protection } from "./document/document";
export { createPdf, type CreateOptions } from "./document/create";
export { type LoadOptions, loadPdf } from "./document/load";
export {
  extractPages,
  type ExtractPagesOptions,
  type MergeOptions,
  mergePdfs,
} from "./document/merge";
export { addPage, type AddPageOptions, movePage, removePage } from "./document/pages";
export { drawPage } from "./document/draw-page";
export { flattenPdf } from "./document/flatten";
export { protectPdf, unprotectPdf } from "./document/protect";
export { savePdf, type SaveOptions } from "./document/save";
export type {
  ButtonAction,
  PrintAction,
  ResetFormAction,
  SubmitFormAction,
  SubmitFormat,
} from "./forms/button-action";
export { readFdf } from "./forms/fdf";
export type { FieldAlign } from "./forms/field-text";
export type { FieldOption, PdfDropdown, PdfListField } from "./forms/choice-fields";
export type { FieldPlace, FieldStyle, FieldValue, PdfField } from "./forms/field";
export type { AnyField } from "./forms/fields";
export {
  addButton,
  addCheckbox,
  addDropdown,
  addListField,
  addRadioGroup,
  addSignatureField,
  addTextField,
} from "./forms/add-field";
export { setButtonAction, setFieldLook, setFieldStyle } from "./forms/field-look";
export { fillForm, readFormValues } from "./forms/fill-form";
export { flattenField, flattenForm } from "./forms/flatten-form";
export { setFormFonts } from "./forms/form";
export {
  getButton,
  getCheckbox,
  getDropdown,
  getField,
  getFields,
  getListField,
  getRadioGroup,
  getSignatureField,
  getTextField,
} from "./forms/get-fields";
export { removeField } from "./forms/remove-field";
export type {
  ButtonOptions,
  CheckboxOptions,
  DropdownOptions,
  FieldOptions,
  FieldPosition,
  ListFieldOptions,
  RadioGroupOptions,
  SignatureFieldOptions,
  TextFieldOptions,
} from "./forms/new-field";
export type { PdfPushButton } from "./forms/push-button";
export type { PdfSignatureField } from "./forms/signature-field";
export type { PdfTextField } from "./forms/text-field";
export type { PdfCheckbox, PdfRadioGroup } from "./forms/toggle-fields";
export type { MarkStyle } from "./forms/marks";
export {
  findMissingLetters,
  type Font,
  type FontOptions,
  getStandardFont,
  loadFont,
} from "./fonts/font";
export type { FontMetrics } from "./fonts/metrics";
export type { TextDirection } from "./fonts/bidi";
export type { FontFeatures, ShapedGlyph, TextAround, TextShaper } from "./fonts/shaping";
export type { StandardFontName } from "./fonts/standard-14";
export type {
  Canvas,
  DrawOptions,
  EllipseOptions,
  GroupOptions,
  LineOptions,
  PathOptions,
  Placement,
  RectangleOptions,
  ShapeOptions,
  StrokeOptions,
  TextPlacement,
} from "./graphics/canvas";
export type { Color } from "./graphics/color";
export type { BlendMode } from "./graphics/content";
export type { Gradient, GradientStop, LinearGradient, RadialGradient } from "./graphics/gradient";
export type { Pattern } from "./graphics/pattern";
export { loadImage, type PdfImage } from "./graphics/image";
export type { ImageFile, ImageFileOptions } from "./graphics/image-file";
export { type PageImage, readImages } from "./graphics/page-image";
export { saveImage } from "./graphics/save-image";
export { type Box, Matrix, type Point } from "./graphics/matrix";
export { createStamp, type PdfStamp } from "./graphics/stamp";
export { drawGroup } from "./graphics/draw-group";
export { drawImage, drawStamp } from "./graphics/draw-image";
export { drawEllipse, drawLine, drawPath, drawRectangle } from "./graphics/draw-shapes";
export { drawText, layoutText } from "./graphics/draw-text";
export { reportError, reportWarning } from "./graphics/report";
export {
  type CellStyle,
  drawTable,
  type TableCell,
  type TableColumn,
  type TableLayout,
  type TableOptions,
  type TableRest,
  type TableRow,
  type TableText,
} from "./graphics/table";
export type {
  ListNumbering,
  PdfTag,
  Tag,
  TaggedOptions,
  TagName,
  TagOptions,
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
export type { DecodedImage, ImageDecoder, PdfPlugin } from "./plugins/plugins";
export { PdfError, type PdfErrorCode, type PdfErrorOptions } from "./syntax/errors";
export { type DecodedStream, decodeStream } from "./syntax/filters";
// Only for @kradat/svg, for the same reasons as below
export { type PathOutput, readPath } from "./graphics/path";
// Only for the other packages of Kradat, so not in the documentation. They cannot be marked as internal, because
// these packages are built with the published types
export { contentStreams, joinContent, pageResources } from "./document/page-content";
export type { PageEntry } from "./document/page-tree";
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
export { boxFromArray, intersect } from "./graphics/matrix";
export { clearInterpolate, readContent } from "./graphics/read-content";
export { addTag, isStandardType, standardType } from "./graphics/tags";
export { ByteBuffer } from "./syntax/bytes";
export { isDevelopment } from "./syntax/errors";
export { sha1, sha256, sha384, sha512 } from "./syntax/hashes";
export { visitNumberTree } from "./syntax/number-tree";
export { deref, isName, toDict } from "./syntax/values";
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
export type { FindOptions } from "./text/find-text";
export {
  type Area,
  getTextIn,
  type PageText,
  type PageTextLine,
  type PageTextSpan,
  type Quad,
  type TextMatch,
} from "./text/page-text";
export { findText, type PageMatch, readText, type ReadTextOptions } from "./text/read-text";
