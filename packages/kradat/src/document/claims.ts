/**
 * What an opened file says about itself, such as that it is PDF/A. That was true for what it had, but
 * whoever changes it may not even know about it, and only `setTargetStandards()` has the rules. So this
 * finds what breaks them for sure, and tells about all the rest that nobody has checked.
 */

import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { sameValue } from "../syntax/store";
import { deref, PdfDict, PdfRef, PdfStream, type PdfValue, toDict } from "../syntax/values";
import { usedChanges, type WriteOptions } from "../syntax/writer";
import type { PdfDocument } from "./document";
import { parseXmp, XMP_PROPERTIES } from "./info";
import type { SavePdfOptions } from "./save";
import {
  claimedStandards,
  NO_LANGUAGE,
  NO_TITLE,
  problemsOfFile,
  removeClaims,
  standardError,
} from "./standards";

/** What can change in an object, because what is new there is an object of its own, or breaks nothing */
const HARMLESS = new Set([
  // Fields that are filled in or signed (12.7.3 and 12.7.4)
  ...["V", "AS", "AP", "I", "TI", "RV", "M", "DA", "Q"],
  // The form itself, and what helps to check signatures later on
  ...["Fields", "SigFlags", "DR", "DSS", "Extensions"],
  // Which pages, tags and numbers of tags there are
  ...["Kids", "Count", "Parent", "K", "Nums", "Limits", "ParentTree", "ParentTreeNextKey"],
  ...["StructParents", "Tabs"],
  // How viewers show the document
  ...["Metadata", "Lang", "PageLabels", "ViewerPreferences", "Rotate"],
]);
/** What has the annotations of a page or the form in it, unless these are objects of their own */
const HOLDERS = new Set(["Annots", "AcroForm"]);
/** Fields lead to these, but they are no part of the form */
const OUTSIDE = new Set(["Catalog", "Pages", "Page", "StructElem"]);

/**
 * Look before the document is written if it is still what the file said, as far as that is known.
 * What it cannot be anymore, it does not say anymore.
 *
 * @returns How it has to be written
 */
export function followClaims(
  pdf: PdfDocument,
  { incremental = false, objectStreams }: SavePdfOptions,
): WriteOptions {
  const { context, info } = pdf;
  const claims = claimedStandards(info);
  // It is based on PDF 1.4, which does not have them (ISO 19005-1, 6.1.4)
  const isWithoutStreams = (claim: string) => claim.startsWith("PDF/A-1");
  const fonts = context.fonts.missing.map(name => `The font ${name} is not embedded`);
  const broken = claims
    .map(standard => ({
      standard,
      problems: [
        ...problemsOfFile(pdf, standard, incremental),
        ...(standard === "PDF/UA-1" ? lostIn(pdf) : []),
        ...(isWithoutStreams(standard) && objectStreams && !incremental
          ? ["The document: it is saved with objectStreams"]
          : []),
        ...fonts,
      ],
    }))
    .filter(({ problems }) => problems.length > 0);
  const left = claims.filter(claim => !broken.some(({ standard }) => standard === claim));

  if (left.length > 0 && hasNewContent(pdf)) {
    const names = left.join(" and ");
    const error = new PdfError(
      "standard",
      `The file says that it follows ${names}, but nobody has checked the new content. Check it with ` +
        "setTargetStandards(), or pass an empty list to it, so that the file no longer says this",
    );

    context.warn(error, [error.message]);
  }

  if (broken.length > 0) {
    const error = standardError(broken);

    // Nobody has asked for the standard here, so this is no mistake
    context.warn(error, [error.message], "\nThe file no longer says that it does");
    removeClaims(
      info,
      broken.map(({ standard }) => standard),
    );
  }

  return { objectStreams: left.some(isWithoutStreams) ? false : undefined };
}

/**
 * What PDF/UA asks for, and somebody has removed. If the file never had it, that is its own mistake, and to correct it
 * would be a change after a signature.
 */
function lostIn({ catalog, info, context: { objects } }: PdfDocument): string[] {
  const before = (value: PdfValue | undefined): PdfValue =>
    value instanceof PdfRef ? objects.read(value.num) : null;
  const metadata = before(catalog.raw("Metadata"));
  const hadTitle =
    metadata instanceof PdfStream &&
    parseXmp(decodeStream(metadata).data).get(XMP_PROPERTIES.Title);
  const hadLanguage = toDict(before(objects.trailer.raw("Root")))?.text("Lang");

  return [
    ...(hadTitle && !info.title ? [`The document: ${NO_TITLE}`] : []),
    ...(hadLanguage && !catalog.text("Lang") ? [`The document: ${NO_LANGUAGE}`] : []),
  ];
}

/**
 * Whether there is something that could break a rule. Filling in and signing do not count, because
 * they only show what the form was made for. The wrong colors or a picture in a field are missed there.
 */
function hasNewContent(pdf: PdfDocument): boolean {
  const { objects } = pdf.context;
  const known = contentOfForm(pdf);

  return [...usedChanges(objects)].some(
    ([num, value]) => !known.has(value) && !isHarmless(value, objects.read(num)),
  );
}

/** Whether a changed object is still fine if all others are. */
function isHarmless(value: PdfValue, before: PdfValue): boolean {
  if (value === null || value instanceof PdfRef || sameValue(value, before)) {
    return true;
  }

  if (Array.isArray(value)) {
    const old = Array.isArray(before) ? before : [];

    return value.every(
      item => !(item instanceof PdfDict) || old.some(other => sameValue(item, other)),
    );
  }

  if (!(value instanceof PdfDict)) {
    return false;
  }

  // The tag of a field that was signed
  if (value.name("Type") === "StructElem" && value.name("S") === "Form") {
    return true;
  }

  const old = before instanceof PdfDict ? before : new PdfDict();

  return [...new Set([...value.keys(), ...old.keys()])].every(key => {
    const [item, other] = [value.raw(key) ?? null, old.raw(key) ?? null];

    return (
      HARMLESS.has(key) || sameValue(item, other) || (HOLDERS.has(key) && isHarmless(item, other))
    );
  });
}

/** What the fields show, the signatures, and what the document says about itself */
function contentOfForm({ catalog, context: { objects } }: PdfDocument): Set<PdfValue> {
  const fields = new Set(catalog.dict("AcroForm")?.array("Fields")?.map(toDict));
  const waiting = [objects.trailer.raw("Info"), catalog.raw("Metadata"), catalog.raw("DSS")];
  const found = new Set<PdfValue>();

  for (const field of fields) {
    // Damaged files can have a field in itself, but a set has it only once
    field?.array("Kids")?.forEach(kid => fields.add(toDict(kid)));
    waiting.push(field?.raw("AP"), field?.raw("V"));

    // Whoever signs can add the field for it
    if (field?.name("FT") === "Sig") {
      found.add(field);
    }
  }

  while (waiting.length > 0) {
    const value = deref(waiting.pop());
    const dict = toDict(value);

    if (found.has(value) || (dict && OUTSIDE.has(dict.name("Type") ?? ""))) {
      continue;
    }

    if (Array.isArray(value)) {
      waiting.push(...value);
    } else if (dict) {
      waiting.push(...dict.entries().map(([, item]) => item));
    } else {
      continue;
    }

    found.add(value);
  }

  return found;
}
