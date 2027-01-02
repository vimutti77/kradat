/**
 * Finds what was changed in a document after it was signed.
 *
 * Changes are written behind the signed file, and can replace any object in it. So the document is
 * compared as a whole with what it was when it was signed. Everything that is not known to be
 * harmless counts as a change, and not the other way around: that is how signatures were tricked
 * ("1 Trillion Dollar Refund", ACM CCS 2019, and "Shadow Attacks", NDSS 2021).
 */

import { HIDDEN } from "../annotations/appearance";
import { ObjectStore } from "../syntax/store";
import { readUpdates } from "../syntax/updates";
import { type PdfArray, PdfDict, PdfStream } from "../syntax/values";
import { DocumentContext } from "./context";
import { PdfDocument } from "./document";
import { isReadTheSame, pairTags } from "./later-tags";
import { dictsIn, match, valueOf, Versions } from "./versions";

/** A change after a signature */
export type LaterChange =
  /**
   * Somebody else signed. `page` is there if people can see the signature, and the document did not have this field
   * before. Such a field can cover the content of the page. The first page is 0
   */
  | { readonly type: "signature"; readonly field: string; readonly page?: number }
  /** A server confirmed the date of the document. Nobody can see this on a page */
  | { readonly type: "timestamp"; readonly field: string }
  /** A field was filled in, or looks different now */
  | { readonly type: "field"; readonly field: string }
  /** A comment or a link was added, changed or removed. The first page is 0 */
  | { readonly type: "comment"; readonly page: number }
  /** The content of a page changed, or a page was added, moved or removed */
  | { readonly type: "page"; readonly page: number }
  /** Information about the document, such as its title, or the date of the last change */
  | { readonly type: "info" }
  /**
   * Anything else. `entry` is the name of the changed entry in the catalog, such as `Names` for
   * attachments and scripts. It is missing if the file is damaged, so that programs can show
   * different things
   */
  | { readonly type: "other"; readonly entry?: string };

/** A field, or a place where it is on a page, in both versions */
interface FieldPair {
  before: PdfDict;
  after: PdfDict;
  name: string;
  isSignature: boolean;
  /** Whether it was signed in between */
  isNewlySigned: boolean;
}

/** What is known of the fields above one */
type Above = Omit<FieldPair, "before" | "after">;

const TOP: Above = { name: "", isSignature: false, isNewlySigned: false };

/** Damaged files can have fields and pages that contain themselves */
const MAX_DEPTH = 32;

/** What filling in a field changes, with how it is written (12.5.2, 12.7.3 and 12.7.4) */
const VALUE_KEYS = new Set(["V", "AP", "AS", "I", "TI", "RV", "M", "DA", "Q"]);
/** The same for signing, which can also show the field */
const SIGNING_KEYS = new Set(["V", "AP", "AS", "M", "F", "MK", "DA", "Ff"]);

/** What pages take from the nodes above them (7.7.3.4), and which pages there are */
const PAGE_KEYS = ["Resources", "MediaBox", "CropBox", "Rotate"];
const TREE_KEYS = ["Kids", "Count", "Parent"];

/** Entries of pages that change nothing to see. The last ones come with tags for annotations */
const UNSEEN_PAGE_KEYS = new Set(["Annots", "LastModified"]);
const TAG_KEYS = new Set(["StructParents", "Tabs"]);

/** Entries of the catalog that help to check signatures later on (ETSI EN 319 142-1, 5.4.2) */
const VALIDATION_KEYS = new Set(["DSS", "Extensions"]);
const INFO_KEYS = new Set(["Metadata", "Version"]);

const READ_ONLY = 1;

/** All changes between two versions of a document. */
export function laterChanges(before: PdfDocument, after: PdfDocument): LaterChange[] {
  const { source, security } = after.objects;
  const removed = readUpdates(before.objects, after.objects);
  const changes = new Comparison(before, after).run();

  if (!removed) {
    // Programs can show different things, and this has compared only one of them
    changes.unshift({ type: "other" });
  } else if (source && removed.size > 0) {
    // What a later update removed again is still there for programs that search the file
    const entries = new Map([...source.entries, ...removed]);
    const store = ObjectStore.ofSource({ ...source, entries }, security);

    changes.push(...new Comparison(before, new PdfDocument(new DocumentContext(store, {}))).run());
  }

  return [...new Map(changes.map(change => [Object.values(change).join(), change])).values()];
}

class Comparison {
  private readonly changes = new Map<string, LaterChange>();
  private readonly versions = new Versions();
  private readonly fields: FieldPair[] = [];
  /** The places of new signatures, with the names of their fields */
  private readonly newWidgets = new Map<PdfDict, string>();
  private readonly newFields = new Set<PdfDict>();
  /** The names of the new ones that people can see */
  private readonly shown = new Set<string>();
  private readonly removedComments = new Set<PdfDict>();

  constructor(
    private readonly before: PdfDocument,
    private readonly after: PdfDocument,
  ) {}

  run(): LaterChange[] {
    const { before, after, versions } = this;
    const [oldCatalog, catalog] = [before.catalog, after.catalog];
    const [oldForm, form] = [oldCatalog.dict("AcroForm"), catalog.dict("AcroForm")];
    const [oldTags, tags] = [oldCatalog, catalog].map(dict => dict.dict("StructTreeRoot"));

    versions.pair(oldCatalog, catalog);

    const pages = this.pairPages();
    const nodes = this.pairTree(pages);
    const tagPairs = tags && pairTags(versions, oldTags ?? new PdfDict(), tags);

    this.pairFields(oldForm?.array("Fields"), form?.array("Fields"), TOP);

    const annotations = pages.map(page => this.pairAnnotations(page));

    // From here on, all is known that has rules of its own
    for (const page of pages) {
      this.comparePage(page);
    }

    const isSameNode = ([old, now]: [PdfDict, PdfDict]): boolean =>
      TREE_KEYS.every(key => versions.same(old.raw(key), now.raw(key)));

    if (!nodes.every(isSameNode)) {
      this.add({ type: "other", entry: "Pages" });
    }

    for (const { before: old, after: now, page, isField } of annotations.flat()) {
      if (versions.changedKeys(old, now).length > 0) {
        this.add({ type: isField ? "page" : "comment", page });
      }
    }

    for (const field of this.fields) {
      this.compareField(field);
    }

    this.compareForm(oldForm, form);
    this.compareCatalog(
      tagPairs ? isReadTheSame(versions, tagPairs, this.removedComments) : oldTags === undefined,
    );

    return [...this.changes.values()];
  }

  private add(change: LaterChange): void {
    this.changes.set(Object.values(change).join(), change);
  }

  /** @param page Where people can see it, if the field is new */
  private addSigned(name: string, field: PdfDict, page?: number): void {
    const isShown = page !== undefined || placesOf(field).some(isShownAt);

    // There is only one change for each field, also if it is on several pages
    this.changes.set(
      `signed ${name}`,
      page !== undefined
        ? { type: "signature", field: name, page }
        : { type: isTimestamp(field) && !isShown ? "timestamp" : "signature", field: name },
    );
  }

  private compareCatalog(areTagsFine: boolean): void {
    const [old, now] = [this.before.catalog, this.after.catalog];
    const [oldTrailer, trailer] = [this.before, this.after].map(pdf => pdf.objects.source?.trailer);

    for (const key of this.versions.changedKeys(old, now)) {
      if (INFO_KEYS.has(key)) {
        this.add({ type: "info" });
      } else if (key !== "AcroForm" && key !== "StructTreeRoot" && !VALIDATION_KEYS.has(key)) {
        this.add({ type: "other", entry: key });
      }
    }

    if (!areTagsFine) {
      this.add({ type: "other", entry: "StructTreeRoot" });
    }

    if (!this.versions.same(oldTrailer?.raw("Info"), trailer?.raw("Info"))) {
      this.add({ type: "info" });
    }

    if (!this.versions.same(oldTrailer?.raw("Encrypt"), trailer?.raw("Encrypt"))) {
      this.add({ type: "other", entry: "Encrypt" });
    }
  }

  /** Find the pages that are in both versions, at the same place. */
  private pairPages(): AnnotationHolder[] {
    const { before, after } = this;
    const count = Math.max(before.pages.length, after.pages.length);

    return Array.from({ length: count }, (_, i) => i).flatMap(page => {
      const [old, now] = [before.pages[page], after.pages[page]];

      if (old?.ref.num === now?.ref.num && this.versions.pair(old.dict, now.dict)) {
        return [{ before: old.dict, after: now.dict, page }];
      }

      this.add({ type: "page", page });

      return [];
    });
  }

  /** Find the nodes above the pages. */
  private pairTree(pages: readonly AnnotationHolder[]): [PdfDict, PdfDict][] {
    const nodes: [PdfDict, PdfDict][] = [];
    const visit = (old: PdfDict | undefined, now: PdfDict | undefined): void => {
      if (old && now && !this.versions.isPaired(old, now)) {
        this.versions.pair(old, now);
        nodes.push([old, now]);
        visit(old.dict("Parent"), now.dict("Parent"));
      }
    };

    visit(this.before.catalog.dict("Pages"), this.after.catalog.dict("Pages"));

    for (const { before, after } of pages) {
      visit(before.dict("Parent"), after.dict("Parent"));
    }

    return nodes;
  }

  private comparePage({ before, after, page }: AnnotationHolder): void {
    const changed = this.versions
      .changedKeys(before, after)
      .filter(key => !UNSEEN_PAGE_KEYS.has(key) && !(TAG_KEYS.has(key) && !before.has(key)));

    if (changed.length > 0 || !this.inheritsTheSame(before, after)) {
      this.add({ type: "page", page });
    }
  }

  private inheritsTheSame(before: PdfDict, after: PdfDict, depth = 0): boolean {
    const [old, now] = [before, after].map(dict => dict.dict("Parent"));

    if (!old || !now || depth > MAX_DEPTH) {
      return old === now;
    }

    return (
      PAGE_KEYS.every(key => this.versions.same(old.raw(key), now.raw(key))) &&
      this.inheritsTheSame(old, now, depth + 1)
    );
  }

  /** Find the annotations that are in both versions. The others are changes already. */
  private pairAnnotations({ before, after, page }: AnnotationHolder): Annotation[] {
    const { pairs, removed, added, isInOrder } = match(
      before.array("Annots"),
      after.array("Annots"),
    );
    const found: Annotation[] = [];

    for (const [old, now] of pairs) {
      const isField = isWidget(old) || isWidget(now);

      if (isField && !this.versions.isPaired(old, now)) {
        const [top, topNow] = [topOf(old), topOf(now)];

        // Some programs forget to list the fields that they put on a page
        if (top.has("T") && !this.versions.isPaired(top, topNow)) {
          this.pairField(top, topNow, TOP, 0);
        }
      }

      if (!this.versions.isPaired(old, now)) {
        found.push({ before: old, after: now, page, isField });
      }

      if (!this.versions.pair(old, now)) {
        this.add({ type: "page", page });
      }
    }

    for (const dict of removed) {
      if (isWidget(dict)) {
        this.add({ type: "page", page });
      } else {
        this.add({ type: "comment", page });
        this.removedComments.add(dict);
      }
    }

    for (const dict of added) {
      if (!isWidget(dict)) {
        this.add({ type: "comment", page });
        continue;
      }

      if (!this.newWidgets.has(dict)) {
        this.addSignature(topOf(dict), TOP, 0);
      }

      const name = this.newWidgets.get(dict);

      if (name === undefined) {
        this.add({ type: "page", page });
      } else if (isShownAt(dict) && !this.shown.has(name)) {
        this.shown.add(name);
        this.addSigned(name, dict, page);
      }
    }

    if (!isInOrder) {
      this.add({ type: "page", page });
    }

    return found;
  }

  /** Find the fields that are in both versions. The others are changes already. */
  private pairFields(
    before: PdfArray | undefined,
    after: PdfArray | undefined,
    above: Above,
    depth = 0,
  ): void {
    const { pairs, removed, added } = match(before, after);

    for (const [old, now] of pairs) {
      this.pairField(old, now, above, depth);
    }

    const areSignatures = added.map(dict => this.addSignature(dict, above, depth));

    if (removed.length > 0 || areSignatures.includes(false)) {
      this.add({ type: "other", entry: "AcroForm" });
    }
  }

  private pairField(before: PdfDict, after: PdfDict, above: Above, depth: number): void {
    if (this.versions.isPaired(before, after) || depth > MAX_DEPTH) {
      return;
    }

    const field = {
      before,
      after,
      name: nameBelow(above.name, before),
      isSignature: isSignatureField(before, above),
      isNewlySigned: above.isNewlySigned || (!isSigned(before) && isSigned(after)),
    };

    this.versions.pair(before, after);
    this.fields.push(field);
    this.pairFields(before.array("Kids"), after.array("Kids"), field, depth + 1);
  }

  /** A new field is fine if it has a signature. Gives false if it does not. */
  private addSignature(dict: PdfDict, above: Above, depth: number): boolean {
    const kids = dictsIn(dict.array("Kids"));
    const fields = kids.filter(kid => kid.has("T"));
    const name = nameBelow(above.name, dict);
    const isSignature = isSignatureField(dict, above);

    // No program puts a field into several others. Many levels of them would never end
    if (!dict.has("T") || depth > MAX_DEPTH || this.newFields.has(dict)) {
      return false;
    }

    this.newFields.add(dict);

    if (fields.length > 0) {
      return (
        fields.length === kids.length &&
        !dict.has("V") &&
        !isWidget(dict) &&
        fields.every(kid => this.addSignature(kid, { ...TOP, name, isSignature }, depth + 1))
      );
    }

    if (!isSignature || !isSigned(dict)) {
      return false;
    }

    placesOf(dict).forEach(widget => this.newWidgets.set(widget, name));
    this.addSigned(name, dict);

    return true;
  }

  private compareField({ before, after, name, isSignature, isNewlySigned }: FieldPair): void {
    const changed = this.versions
      .changedKeys(before, after)
      .filter(key => key !== "Kids" && !(key === "Ff" && isOnlyLocked(before, after)));

    if (changed.length === 0) {
      return;
    }

    const usual = isSignature ? SIGNING_KEYS : VALUE_KEYS;

    // A signature that is there already has to stay as it is, with what it looks like
    if ((isSignature && !isNewlySigned) || !changed.every(key => usual.has(key))) {
      this.add({ type: "other", entry: "AcroForm" });
    } else if (!isSignature) {
      this.add({ type: "field", field: name });
    } else if (changed.includes("V")) {
      this.addSigned(name, after);
    }
  }

  /** What all fields have in common */
  private compareForm(before: PdfDict | undefined, after: PdfDict | undefined): void {
    const [old, now] = [before ?? new PdfDict(), after ?? new PdfDict()];
    const isFine = (key: string): boolean => {
      switch (key) {
        // The fields were compared already, and the others do not change what they show
        case "Fields":
        case "SigFlags":
        case "NeedAppearances":
          return true;
        // For new fields. Those that were there would look different with others
        case "DA":
          return !old.has(key);
        case "DR":
          return this.isOnlyExtended(old.dict(key), now.dict(key));
        default:
          return false;
      }
    };

    if (!this.versions.changedKeys(old, now).every(isFine)) {
      this.add({ type: "other", entry: "AcroForm" });
    }
  }

  /** Whether all resources of the form that fields could use are still the same. */
  private isOnlyExtended(before: PdfDict | undefined, after: PdfDict | undefined): boolean {
    return (before?.keys() ?? []).every(category => {
      const [old, now] = [before?.dict(category), after?.dict(category)];

      return (
        category === "ProcSet" ||
        // iText uses the same name again for another drawing. That is fine if no field needs it
        (category === "XObject" && this.fields.every(field => hasOwnResources(field.before))) ||
        (old && now
          ? old.keys().every(key => this.versions.same(old.raw(key), now.raw(key)))
          : this.versions.same(before?.raw(category), after?.raw(category)))
      );
    });
  }
}

/** A page that is in both versions */
interface AnnotationHolder {
  before: PdfDict;
  after: PdfDict;
  /** The first one is 0 */
  page: number;
}

interface Annotation extends AnnotationHolder {
  /** Whether it is a field that does not belong to the form */
  isField: boolean;
}

const isWidget = (dict: PdfDict): boolean => dict.name("Subtype") === "Widget";

/** Where a field without others below it is on pages. */
function placesOf(field: PdfDict): PdfDict[] {
  const kids = dictsIn(field.array("Kids"));

  return kids.length > 0 ? kids : [field];
}

/** Whether people can see something at a place. Most signatures and all timestamps for archives have no size. */
function isShownAt(widget: PdfDict): boolean {
  if (!widget.array("Rect") || ((widget.number("F") ?? 0) & HIDDEN) !== 0) {
    return false;
  }

  const numbers = widget.numbers("Rect") ?? [];
  const [left, bottom, right, top] = numbers;

  // Programs do different things with other areas
  return numbers.length !== 4 || (left !== right && bottom !== top);
}

function topOf(widget: PdfDict): PdfDict {
  let top = widget;

  for (let i = 0; i < MAX_DEPTH; i++) {
    top = top.dict("Parent") ?? top;
  }

  return top;
}

const nameBelow = (above: string, field: PdfDict): string =>
  [above, field.text("T")].filter(part => part).join(".");

const isSignatureField = (field: PdfDict, above: Above): boolean =>
  field.has("FT") ? field.name("FT") === "Sig" : above.isSignature;

const isSigned = (field: PdfDict): boolean => field.dict("V")?.has("Contents") === true;

/** Whether a signature is one of a server that confirms the date (ETSI EN 319 142-1, 5.4.3) */
export const isTimestamp = (field: PdfDict): boolean =>
  field.dict("V")?.name("SubFilter") === "ETSI.RFC3161";

/** Whether nothing was changed but that nobody can type into the field anymore */
const isOnlyLocked = (before: PdfDict, after: PdfDict): boolean =>
  after.number("Ff") === ((before.number("Ff") ?? 0) | READ_ONLY);

/** Whether a field looks the same without the resources of the form */
function hasOwnResources(field: PdfDict): boolean {
  const looks = field.dict("AP");

  return ["N", "R", "D"].every(state => {
    const look = valueOf(looks?.raw(state));
    // One for each state, or only one
    const streams =
      look instanceof PdfDict ? look.entries().map(([, value]) => valueOf(value)) : [look];

    return streams.every(stream => !(stream instanceof PdfStream) || stream.dict.has("Resources"));
  });
}
