/**
 * Makes the pages that say what each function takes and gives, from the types and the comments of the code.
 *
 * What has no comment is a problem. So is something to give that does not say what happens without it, or with `null`,
 * and a type that leads to nothing. That way, readers find out for each name what it can be.
 */

import { Glob } from "bun";
import { join } from "node:path";

import {
  alternativesOf,
  type Comment,
  type Declaration,
  type Member,
  type Parameter,
  readDeclarations,
  type Signature,
  split,
  Types,
} from "./declarations.ts";

const packages = join(import.meta.dir, "../../packages");

interface ReferencePage {
  id: string;
  /** What comes first. Everything else follows, so that what is new does not have to be here */
  order: string[];
  name: string;
  /** The files whose types it has. The longest that fits counts, so a page can have a part of a folder */
  files: string[];
  title: string;
  description: string;
  intro: string;
}

/** In the order of docs/api.md. What is new comes to the page of its folder. */
export const referencePages: ReferencePage[] = [
  {
    id: "document",
    order: [
      ...["createPdf", "loadPdf", "savePdf", "mergePdfs", "extractPages", "addPagesFrom"],
      ...["protectPdf", "unprotectPdf", "flattenPdf", "redact", "updatePdf", "PdfDocument"],
      ...["updateInfo", "PdfInfo", "getInfoEntry", "setInfoEntry"],
      ...["getXmpProperties", "updateXmpProperties"],
      ...["getBookmarks", "addBookmark", "updateBookmark", "removeBookmark", "PdfBookmark"],
      ...["getAttachments", "getAttachment", "addAttachment", "removeAttachment", "PdfAttachment"],
      ...["getLayers", "getLayer", "addLayer", "updateLayer", "flattenLayers", "PdfLayer"],
      ...["addTag", "PdfTag"],
    ],
    name: "Document",
    files: [
      "kradat/document/",
      "kradat/annotations/attached-file",
      "kradat/graphics/tags",
      "kradat/syntax/security",
    ],
    title: "loadPdf, savePdf and mergePdfs: open, save and merge PDF files",
    description:
      "Every function and option for whole PDF files, with types and defaults: load, save, merge, protect, bookmarks, attachments, layers and tags.",
    intro:
      "Open, save, merge and protect files, and work with bookmarks, attachments, layers and tags. Guide: [Documents and pages](../docs/documents.md)",
  },
  {
    id: "page",
    order: [
      ...["addPage", "updatePage", "movePage", "removePage", "PdfPage"],
      ...["PageLabels", "mm", "inch"],
    ],
    name: "Page",
    files: ["kradat/document/page"],
    title: "addPage, updatePage and PdfPage: size, rotation and boxes of PDF pages",
    description:
      "Every function and property of PDF pages, with types and defaults: add, change, move and remove pages, their size, rotation, boxes and numbers.",
    intro:
      "The pages of a document, from `pdf.pages` or `addPage()`. Guide: [Documents and pages](../docs/documents.md)",
  },
  {
    id: "drawing",
    order: [
      ...["drawText", "layoutText", "drawTable", "drawImage", "loadImage", "PdfImage"],
      ...["drawRectangle", "drawEllipse", "drawLine", "drawPath", "drawGroup"],
      ...["createStamp", "drawStamp", "PdfStamp", "drawPage"],
      ...["drawSvg", "loadSvg", "Svg", "Canvas", "Matrix", "reportError", "reportWarning"],
    ],
    name: "Drawing",
    files: ["kradat/graphics/", "kradat/document/draw-page", "kradat/svg/"],
    title: "drawText, drawImage and drawTable: draw on PDF pages",
    description:
      "Every function and option for drawing on PDF pages, with types and defaults: text, images, rectangles, lines, SVG paths, stamps and groups.",
    intro: "Draw text, tables, images and shapes. Guide: [Drawing](../docs/drawing.md)",
  },
  {
    id: "reading",
    order: [
      ...["extractText", "findText", "extractTextIn", "PageText"],
      ...["extractImages", "saveImage", "PageImage"],
    ],
    name: "Reading",
    files: [
      "kradat/text/",
      "kradat/graphics/page-image",
      "kradat/graphics/image-file",
      "kradat/graphics/save-image",
    ],
    title: "extractText, findText and extractImages: extract text and images from PDF pages",
    description:
      "Every function and option for reading PDF pages, with types and defaults: text, lines, positions, fonts, search, and images as files.",
    intro:
      "Extract the text and the images of a page, and search in them. Guide: [Reading text](../docs/reading-text.md)",
  },
  {
    id: "annotations",
    order: [
      ...["getAnnotations", "updateAnnotation", "addLink", "addMarkup", "addNote", "addReply"],
      ...["addTextBoxAnnotation", "addStampAnnotation", "addFileAnnotation"],
      ...["addLineAnnotation", "addPolyLineAnnotation", "addRectangleAnnotation"],
      ...["addEllipseAnnotation", "addPolygonAnnotation", "addInkAnnotation"],
      ...["removeAnnotation", "flattenAnnotation", "flattenAnnotations"],
      ...["PdfAnnotation", "PdfLink", "PdfTextMarkup"],
    ],
    name: "Annotations",
    files: ["kradat/annotations/"],
    title: "addLink, addMarkup and addNote: PDF annotations",
    description:
      "Every function and option for annotations in PDF files, with types and defaults: links, highlights, notes, text boxes and stamps.",
    intro:
      "Links, comments, and everything else that lies on top of a page. Guide: [Links and comments](../docs/annotations.md)",
  },
  {
    id: "forms",
    order: [
      ...["fillForm", "getFormValues", "setFormFonts", "flattenForm", "parseFdf"],
      ...["getFields", "getField", "getTextField", "getCheckbox", "getRadioGroup"],
      ...["getDropdown", "getListBox", "getButton", "getSignatureField"],
      ...["addTextField", "addCheckbox", "addRadioGroup"],
      ...["addDropdown", "addListBox", "addButton", "addSignatureField"],
      ...["updateField", "addFieldPlace", "flattenField", "removeField"],
      "PdfField",
      "PdfTextField",
      "PdfCheckbox",
      "PdfRadioGroup",
      "PdfDropdown",
      "PdfListBox",
      "PdfButton",
      "PdfSignatureField",
    ],
    name: "Forms",
    files: ["kradat/forms/"],
    title: "fillForm, getField and addTextField: PDF forms",
    description:
      "Every function and option for PDF forms, with types and defaults: text fields, check boxes, radio buttons, dropdowns, lists and signature fields.",
    intro: "The form of a document, and its fields. Guide: [Forms](../docs/forms.md)",
  },
  {
    id: "fonts",
    order: [
      ...["loadFont", "getStandardFont", "findMissingLetters", "Font"],
      ...["decompressWoff2", "extractStaticFont", "extractFontAxes"],
    ],
    name: "Fonts",
    files: ["kradat/fonts/"],
    title: "loadFont: fonts for PDF files",
    description:
      "Every function and option for fonts, with types and defaults: font files, the 14 standard fonts, measures, and which letters a font has.",
    intro: "Load fonts, and measure text with them. Guide: [Fonts](../docs/drawing.md#fonts)",
  },
  {
    id: "errors",
    order: ["PdfError"],
    name: "Errors",
    files: ["kradat/syntax/errors"],
    title: "PdfError: all error codes, and what they mean",
    description: "The codes of PdfError, such as invalid-file, password and missing-glyph.",
    intro:
      "The errors that your code or a file can cause. Guide: [Errors in development and production](../docs/documents.md#errors-in-development-and-production)",
  },
  {
    id: "signing",
    order: [
      "sign",
      "loadP12",
      "createSigner",
      "parseCertificates",
      "checkSignatures",
      "isSameCertificate",
      "Certificate",
    ],
    name: "Signing",
    files: ["kradat/signatures/"],
    title: "sign and checkSignatures: sign PDF files, and check signatures",
    description:
      "Every function and option for signatures in PDF files, with types and defaults: sign, checkSignatures, loadP12, createSigner and timestamps.",
    intro: "Sign documents, and check who signed them. Guide: [Signatures](../docs/signatures.md)",
  },
  {
    id: "standards",
    order: ["setTargetStandards"],
    name: "Standards",
    files: ["kradat/standards/"],
    title: "setTargetStandards: make PDF/A and PDF/UA documents",
    description:
      "The function setTargetStandards(), with its types: make PDF/A and PDF/UA files, and check their rules.",
    intro:
      "Documents that follow PDF/A or PDF/UA. Guides: [PDF/A](../docs/pdf-a.md) and [Tags for screen readers](../docs/accessibility.md)",
  },
  {
    id: "plugins",
    order: ["harfbuzz", "thaiBreak", "webp"],
    name: "Plugins",
    files: [
      "kradat/plugins/",
      "kradat/fonts/shaping",
      "plugin-harfbuzz/",
      "plugin-thai-break/",
      "plugin-webp/",
    ],
    title: "PdfPlugin: writing systems and image formats",
    description:
      "The plugins of Kradat and their options, and what your own plugin can add: words, glyphs and image formats.",
    intro:
      "Plugins are passed to `loadPdf()` and `createPdf()` as the option `plugins`. `harfbuzz()` is in the package `@kradat/plugin-harfbuzz`, `thaiBreak()` in `@kradat/plugin-thai-break`, and `webp()` in `@kradat/plugin-webp`. To write your own plugin, see [PdfPlugin](plugins.md#PdfPlugin).",
  },
  {
    id: "objects",
    order: [
      "ObjectStore",
      "PdfDict",
      "PdfName",
      "PdfString",
      "PdfStream",
      "PdfRef",
      "decodeStream",
    ],
    name: "Objects of a file",
    files: ["kradat/syntax/"],
    title: "PdfDict, PdfName and PdfRef: the objects of a PDF file",
    description:
      "The objects that PDF files are made of, for what the functions do not cover: dictionaries, names, strings, streams and references.",
    intro:
      "The raw objects of a PDF file, for everything that the functions do not cover. You need to know the structure of PDF files (ISO 32000).",
  },
];

/** What is public, but only for Kradat itself. */
const notDocumented = new Set(["PdfError.name"]);

/** What a type means for callers, who do not know it. */
const shownAs: Record<string, string> = {
  Drawable: "PdfStamp",
  // Fonts have something else with this name
  Filter: "{ name: string; params: PdfDict | undefined }",
};

/** How the examples call what they have. All others are named after their class. */
const variables: Record<string, string> = {
  PdfDocument: "pdf",
  PdfInfo: "pdf.info",
  ObjectStore: "pdf.objects",
  Canvas: "page",
  PageText: "text",
  PageImage: "image",
  PdfTextMarkup: "annotation",
  PdfLink: "annotation",
  ...Object.fromEntries(
    ["TextField", "Checkbox", "RadioGroup", "Dropdown", "ListBox", "Button"].map(kind => [
      `Pdf${kind}`,
      "field",
    ]),
  ),
  PdfSignatureField: "field",
};

const variableOf = (name: string): string =>
  variables[name] ?? name.replace(/^Pdf/, "").replace(/^[A-Z]/, letter => letter.toLowerCase());

/** What JavaScript, browsers and TypeScript have, so that there is no page for it */
const WELL_KNOWN = new Set([
  ...[
    "Array",
    "ArrayBuffer",
    "CryptoKey",
    "Date",
    "Error",
    "Exclude",
    "Iterable",
    "Iterator",
    "Map",
  ],
  ...["Omit", "Partial", "Promise", "Readonly", "ReadonlyArray", "ReadonlyMap", "Record", "RegExp"],
  ...["Request", "Required", "Response", "Set", "URL", "Uint8Array"],
]);

/** More values than that have a place of their own, and a link to it */
const FEW_VALUES = 8;

const markdown = (text: string): string => Bun.markdown.html(text).trim();

/** What a comment says, for people who do not have the code in front of them. */
function explain(text: string): string {
  const sentences = text
    // The parts of ISO 32000-1 that the code around it is about
    .replace(/\s+\((?:ISO [\d-]+, )?(?:(?:\d+\.)+\d+|Table \d+)(?: and [\d.]+)?\)/g, "")
    .trim();

  // Comments of one line end without it
  return markdown(/[\w`"')%\]}]$/.test(sentences) ? `${sentences}.` : sentences);
}
const code = (text: string): string => `<code>${Bun.escapeHTML(text)}</code>`;

/** A heading that is a link to itself, as in the other pages. */
const heading = (level: number, id: string, html: string): string =>
  `<h${level} id="${id}"><a href="#${id}">${html}</a></h${level}>`;

const headOf = (name: string, { parameters }: Signature): string =>
  `${name}(${parameters.map(({ name }) => name).join(", ")})`;

/** What a comment says about the default, for a place of its own, and the rest of it. */
export function takeDefault(text: string): { text: string; byDefault?: string } {
  const [sentence, start, value] =
    /(^|\s)Defaults\s+to\s+([^]+?)(?:\.(?=\s|$)|$)/.exec(text) ?? ([] as string[]);

  if (sentence === undefined) {
    return { text };
  }

  if (value.length <= 32) {
    return { text: text.replace(sentence, start).trim(), byDefault: value };
  }

  // The whole sentence is too long for that place, so it stays where it is as well
  const [, first] = /^(`[^`]+`|true|false|\d[\d.]*)(?:: |, (?!or |and ))/.exec(value) ?? [];

  return { text, byDefault: first };
}

export class Reference {
  readonly problems = new Set<string>();
  private readonly types: Types;
  /** The page that everything is on, by name */
  private readonly homes = new Map<string, ReferencePage>();
  private readonly exported: Declaration[];
  /** What callers give, and not only get */
  private readonly inputs = new Set<string>();

  private constructor(files: ReadonlyMap<string, Declaration[]>, exports: Map<string, string>) {
    const all = [...files].flatMap(([file, declarations]) =>
      declarations.map(declaration => ({ file, declaration })),
    );
    const isExported = ({ file, declaration: { name } }: (typeof all)[number]): boolean =>
      exports.get(name) === file && !notDocumented.has(name);
    const exported = all.filter(isExported);

    this.exported = exported.map(({ declaration }) => declaration);
    this.types = new Types(
      this.exported,
      all.map(({ declaration }) => declaration),
    );

    for (const { file, declaration } of exported) {
      const [home] = referencePages
        .flatMap(page => page.files.map(start => ({ page, start })))
        .filter(({ start }) => file.startsWith(start))
        .sort((a, b) => b.start.length - a.start.length);

      if (home) {
        this.homes.set(declaration.name, home.page);
      } else {
        this.problems.add(`${file} needs a page in scripts/site/reference.ts`);
      }
    }

    for (const { kind, members, signature } of this.exported) {
      const signatures = kind === "class" ? members.map(({ signature }) => signature) : [signature];

      for (const { parameters } of signatures.filter(signature => signature !== undefined)) {
        parameters.forEach(({ type }) => this.addInputs(type));
      }
    }
  }

  /** Read what `bun run build` has written. */
  static async read(): Promise<Reference> {
    const files = new Map<string, Declaration[]>();
    const exports = new Map<string, string>();

    for (const path of [...new Glob("*/dist/**/*.d.ts").scanSync(packages)].sort()) {
      const [name, , ...rest] = path.replaceAll("\\", "/").split("/");
      const file = `${name}/${rest.join("/")}`;
      const source = await Bun.file(join(packages, path)).text();

      files.set(file, readDeclarations(source));

      if (file === `${name}/index.d.ts`) {
        for (const [, names, from] of source.matchAll(
          /^export [^{]*\{([^}]+)\} from "\.\/([^"]+)\.js"/gm,
        )) {
          for (const exported of names.split(",")) {
            exports.set(exported.replace("type ", "").trim(), `${name}/${from}.d.ts`);
          }
        }

        for (const [, exported] of source.matchAll(/^export declare \w+ (\w+)/gm)) {
          exports.set(exported, file);
        }
      }
    }

    return new Reference(files, exports);
  }

  /** One of the pages, as HTML. Links in it go to files in the repository, or to the other pages. */
  render(page: ReferencePage): string {
    const placeOf = ({ name }: Declaration): number =>
      page.order.includes(name) ? page.order.indexOf(name) : page.order.length;
    const own = this.exported
      .filter(({ name }) => this.homes.get(name) === page)
      .sort((a, b) => placeOf(a) - placeOf(b));
    const shown = new Set<string>();
    const functions = new Map<string, number>();
    const parts = own.flatMap(declaration => {
      const { kind, name, signature } = declaration;

      if (kind === "class") {
        return [this.renderClass(declaration, shown)];
      }

      if (!signature) {
        return [];
      }

      const count = (functions.get(name) ?? 0) + 1;

      functions.set(name, count);

      return [this.renderFunction(declaration, shown, idOf(name, count))];
    });
    const types = own
      .filter(({ kind, name, signature }) => kind !== "class" && !signature && !shown.has(name))
      .map(declaration => this.renderType(declaration));

    return [
      `<h1>${page.name}</h1>`,
      markdown(page.intro),
      ...parts,
      ...(types.length > 0 ? [heading(2, "types", "Types"), ...types] : []),
    ].join("\n");
  }

  /**
   * Where the details are for something in docs/api.md, such as `addPage(pdf)`. Undefined if it is
   * not the name of anything.
   */
  linkFor(source: string): string | undefined {
    const [, path, name, call] = /^(?:([\w.]+)\.)?(\w+)(\()?/.exec(source) ?? [];

    if (!name) {
      return undefined;
    }

    if (!path) {
      const declaration = this.exported.find(declaration => declaration.name === name);

      if (declaration && (call || declaration.kind === "class")) {
        return this.addressOf(name);
      }

      return call ? this.memberLink(["Canvas", "PdfPlugin"], name) : undefined;
    }

    const owners = this.exported
      .filter(({ name, kind }) => name === path || (kind === "class" && variableOf(name) === path))
      .map(({ name }) => name);
    const link = this.memberLink(owners, name);

    if (!link) {
      this.problems.add(`docs/api.md has ${source}, but the code does not`);
    }

    return link;
  }

  /**
   * Where the details are for something that a function takes, such as the option `password` of `loadPdf(file, options)`.
   * Undefined if it takes nothing with this name.
   *
   * @param owner The function, or the name of a type for objects of a list
   */
  linkForInput(owner: string, name: string): string | undefined {
    const [, path] = /^(\w+)/.exec(owner) ?? [];
    const ways = this.exported.filter(declaration => declaration.name === path);

    for (const [i, { signature }] of ways.entries()) {
      for (const { name: parameter, type } of signature?.parameters.toReversed() ?? []) {
        if (this.membersFor(type)?.some(member => member.name === name)) {
          return `${this.homes.get(path)!.id}.md#${idOf(path, i + 1)}.${parameter}.${name}`;
        }
      }

      if (!signature && this.types.membersOf(path)?.some(member => member.name === name)) {
        return this.homes.has(path) ? `${this.addressOf(path)}.${name}` : undefined;
      }
    }

    return undefined;
  }

  /** The function that changes a property of docs/api.md, such as `page.rotation`. */
  linkForChange(source: string): string | undefined {
    const [, path, name] = /^([\w.]+)\.(\w+)$/.exec(source) ?? [];

    for (const { kind, name: owner } of this.exported) {
      const changer = kind === "class" && variableOf(owner) === path && this.changerOf(owner, name);

      if (changer) {
        return this.addressOf(changer);
      }
    }

    return undefined;
  }

  /** The function that changes a property of an object of this class. */
  private changerOf(owner: string, name: string): string | undefined {
    const changer = `update${owner === "PdfDocument" ? "Pdf" : owner.replace(/^Pdf/, "")}`;
    const { signature } = this.exported.find(declaration => declaration.name === changer) ?? {};

    if (signature) {
      const [, { type }] = signature.parameters;

      return this.types.membersOf(type)?.some(member => member.name === name) ? changer : undefined;
    }

    // Such as a text field, which is a field
    return this.types
      .get(owner)
      ?.parents.map(parent => this.changerOf(parent, name))
      .find(changer => changer !== undefined);
  }

  /** What a parameter has, if that is said below it. Boxes and points are the same everywhere. */
  private membersFor(type: string): Member[] | undefined {
    return isPlace(type) || type in shownAs ? undefined : this.types.membersOf(type);
  }

  private memberLink(owners: readonly string[], name: string): string | undefined {
    const owner = owners.find(owner => {
      const declaration = this.types.get(owner)!;
      const members =
        declaration.kind === "class" ? this.ownMembers(declaration) : declaration.members;

      return members.some(member => member.name === name && !this.isHidden(owner, member));
    });

    return owner && `${this.addressOf(owner)}.${name}`;
  }

  private addressOf(name: string): string {
    return `${this.homes.get(name)!.id}.md#${name}`;
  }

  private isHidden(owner: string, { name }: Member): boolean {
    return notDocumented.has(`${owner}.${name}`);
  }

  /** Remember what a type is made of. */
  private addInputs(type: string): void {
    // A value such as `"Source"` is no name of a type
    for (const [, name] of type.matchAll(/"[^"]*"|\b([A-Z]\w+)/g)) {
      const declaration = name ? this.types.get(name) : undefined;

      if (declaration && declaration.kind !== "class" && !this.inputs.has(name)) {
        this.inputs.add(name);
        this.addInputs(declaration.type);
        declaration.parents.forEach(parent => this.addInputs(parent));
        declaration.members.forEach(({ type = "" }) => this.addInputs(type));
      }
    }
  }

  /** The members of a class, with those of classes above it that nobody outside knows. */
  private ownMembers({ name, members, parents }: Declaration): Member[] {
    const above = parents
      .map(parent => this.types.get(parent))
      .filter(parent => parent !== undefined)
      .filter(({ name }) => !this.homes.has(name))
      .flatMap(parent => this.ownMembers(parent));
    // What a class says again can have its comment above
    const own = members.map(member =>
      member.comment.text
        ? member
        : { ...member, comment: this.commentAbove(parents, member.name) ?? member.comment },
    );
    const names = new Set(own.map(({ name }) => name));

    return [...own, ...above.filter(({ name }) => !names.has(name))].filter(
      // Every object has this one
      member => member.name !== "toString" && !this.isHidden(name, member),
    );
  }

  /** What the classes above say about a member. */
  private commentAbove(parents: readonly string[], name: string): Comment | undefined {
    for (const parent of parents) {
      const { members = [], parents: more = [] } = this.types.get(parent) ?? {};
      const comment = members.find(member => member.name === name)?.comment;
      const found = comment?.text ? comment : this.commentAbove(more, name);

      if (found) {
        return found;
      }
    }

    return undefined;
  }

  private renderClass(declaration: Declaration, shown: Set<string>): string {
    const { name, comment, parents } = declaration;
    const members = this.ownMembers(declaration);
    const nameOf = (member: Member): string =>
      `${member.isStatic ? name : variableOf(name)}.${member.name}`;
    const known = parents.filter(parent => this.homes.has(parent));
    const items = members.find(({ name }) => name === "[Symbol.iterator]")?.signature;
    const properties = members.filter(({ type }) => type !== undefined);
    const explained = this.explained(members);
    const ids = new Map<string, number>();
    const methods = members.flatMap(member => {
      const { name: method, signature, comment } = member;

      // Constructors that take what only Kradat has are not for others
      if (!signature || method.startsWith("[") || signature.parameters.some(isInternal)) {
        return [];
      }

      const count = (ids.get(method) ?? 0) + 1;
      const id = idOf(`${name}.${method}`, count);

      ids.set(method, count);

      return method === "constructor"
        ? {
            ...{ id, count, name: `new ${name}`, signature: { ...signature, returns: name } },
            comment: comment.text ? comment : { ...comment, text: `Make a \`${name}\`.` },
          }
        : { id, count, name: nameOf(member), signature, comment };
    });

    this.needsComment(name, comment);

    for (const { owner, name, type = "", comment } of properties) {
      this.needsComment(`${owner}.${name}`, comment, type);
    }

    return [
      heading(2, name, code(name)),
      explain(comment.text),
      ...known.map(parent => `<p>It also includes everything from ${this.typeHtml(parent)}.</p>`),
      ...(items
        ? [
            `<p>To go through all entries, use <code>for … of</code>. Each entry is ${this.typeHtml(items.returns.replace(/^Iterator<(.*)>$/, "$1"))}.</p>`,
          ]
        : []),
      // Many properties can be in front of them
      ...(methods.length > 1
        ? [
            `<p class="methods">${methods
              .filter(({ count }) => count === 1)
              .map(({ id, name }) => `<a href="#${id}">${code(`${name}()`)}</a>`)
              .join(" ")}</p>`,
          ]
        : []),
      ...(properties.length > 0
        ? [
            '<dl class="options">',
            ...properties.map(member => {
              const changer = this.changerOf(name, member.name);

              return this.renderRow({
                id: `${name}.${member.name}`,
                name: nameOf(member),
                type: member.type!,
                comment: member.comment,
                label: changer ? `✎ <a href="${this.addressOf(changer)}">${changer}()</a>` : "",
              });
            }),
            "</dl>",
          ]
        : []),
      ...methods.map(method => this.renderCall({ ...method, level: 3, shown, explained })),
    ].join("\n");
  }

  /** What the methods of a class say about their parameters. The same name means the same in all of them. */
  private explained(members: readonly Member[]): Map<string, string> {
    const constructor = members.find(({ name }) => name === "constructor")?.signature;
    const properties = members.filter(({ name }) =>
      constructor?.parameters.some(parameter => parameter.name === name),
    );

    return new Map([
      ...properties.map(({ name, comment }) => [name, comment.text] as const),
      ...members.flatMap(({ comment }) => [...comment.params]).reverse(),
    ]);
  }

  private renderFunction(
    { name, comment, signature }: Declaration,
    shown: Set<string>,
    id: string,
  ): string {
    return this.renderCall({ level: 2, id, name, comment, signature: signature!, shown });
  }

  private renderCall(call: {
    level: number;
    id: string;
    name: string;
    comment: Comment;
    signature: Signature;
    shown: Set<string>;
    explained?: ReadonlyMap<string, string>;
  }): string {
    const { level, id, name, comment, shown } = call;
    const params = new Map([...(call.explained ?? []), ...comment.params]);
    // Nobody can make what only Kradat knows
    const parameters = call.signature.parameters.filter(
      ({ type, isOptional }) =>
        !(isOptional && this.types.get(type)?.kind === "class" && !this.homes.has(type)),
    );
    const { returns } = call.signature;

    this.needsComment(id, comment);

    return [
      heading(level, id, code(headOf(name, { parameters, returns }))),
      explain(comment.text),
      ...(comment.example ? [markdown(`\`\`\`ts\n${comment.example}\n\`\`\``)] : []),
      ...(parameters.length > 0
        ? [
            '<dl class="options">',
            ...parameters.map(parameter => this.renderParameter(parameter, params, id, shown)),
            "</dl>",
          ]
        : []),
      ...(returns === "void"
        ? []
        : [
            `<div class="returns">Returns ${this.typeHtml(returns)}${comment.returns ? explain(comment.returns) : ""}</div>`,
          ]),
    ].join("\n");
  }

  /** A parameter, with everything that an object for it can have. */
  private renderParameter(
    { name, type, isOptional, comment }: Parameter,
    params: ReadonlyMap<string, string>,
    owner: string,
    shown: Set<string>,
  ): string {
    const { text: about, byDefault } = takeDefault(
      params.get(name) || comment.text || this.commentOf(type),
    );
    const members = this.membersFor(type);
    const isFirst = members && this.homes.has(type) && !shown.has(type);

    if (isFirst) {
      shown.add(type);
    }

    if (!about && !members && !this.isObject(type)) {
      this.problems.add(
        `${owner} does not say what "${name}" is. Add @param ${name} to its comment`,
      );
    }

    return [
      this.renderRow({
        id: isFirst ? type : undefined,
        name,
        // What it has is below, so its type only matters if others can use the name
        type: members && !this.hasName(type) ? "object" : type,
        comment: { ...comment, text: about },
        ...labelOf(isOptional, byDefault),
      }),
      ...(members
        ? this.renderMembers(type, members, {
            ...{ prefix: `${name}.`, id: `${owner}.${name}.`, isInput: true },
          })
        : []),
    ].join("\n");
  }

  /** Whether it can only be what other functions give. Its type says which ones, and leads to more about it. */
  private isObject(type: string): boolean {
    return split(type, "|").every(
      part => this.types.get(part)?.kind === "class" && this.homes.has(part),
    );
  }

  /** Whether it is public, or made only of what is public. */
  private hasName(type: string): boolean {
    return split(type, "&").every(part => this.homes.has(part));
  }

  private renderType(declaration: Declaration): string {
    const { name, comment, type } = declaration;
    const members = this.types.membersOf(name);
    const start = [heading(3, name, code(name)), explain(comment.text)];

    if (members) {
      return [
        ...start,
        '<dl class="options">',
        ...this.renderMembers(name, members, { id: `${name}.`, isInput: this.inputs.has(name) }),
        "</dl>",
      ].join("\n");
    }

    const alternatives = alternativesOf(type);

    this.needsComment(name, {
      ...comment,
      text: comment.text || alternatives.map(({ comment }) => comment.text).join(""),
    });

    if (alternatives.every(({ comment }) => !comment.text)) {
      const values = this.types.valuesOf(name);

      return [
        ...start,
        `<p>${values ? values.map(code).join(", ") : this.typeHtml(type)}</p>`,
      ].join("\n");
    }

    return [
      ...start,
      '<dl class="options">',
      ...alternatives.map(({ type, comment }) => this.renderRow({ type, comment, label: "" })),
      "</dl>",
    ].join("\n");
  }

  private renderMembers(
    owner: string,
    members: readonly Member[],
    { prefix = "", id = "", isInput }: { prefix?: string; id?: string; isInput: boolean },
  ): string[] {
    return (
      members
        .filter(member => !this.isHidden(owner, member))
        // What has to be there comes first
        .sort((a, b) => Number(isInput && a.isOptional) - Number(isInput && b.isOptional))
        .map(({ name, owner: declaredBy, type, signature, comment, isOptional }) => {
          const shownType =
            type ??
            `(${signature!.parameters.map(({ name, type }) => `${name}: ${type}`).join(", ")}) => ${signature!.returns}`;
          const { text, byDefault } = takeDefault(comment.text || this.commentOf(shownType));
          const fullName = `${declaredBy ?? owner.replace(/\s+/g, " ")}.${name}`;

          if (isInput) {
            this.checkInput(fullName, shownType, comment, isOptional);
          }

          // The default alone does not say what it is
          this.needsComment(fullName, { ...comment, text });

          return this.renderRow({
            id: id && `${id}${name}`,
            prefix,
            name,
            type: shownType,
            comment: { ...comment, text },
            ...(isInput ? labelOf(isOptional, byDefault) : { label: isOptional ? "optional" : "" }),
          });
        })
    );
  }

  /** Whether a comment says what somebody has to know who gives this. */
  private checkInput(name: string, type: string, { text }: Comment, isOptional: boolean): void {
    // What is left out of these stays as it is, which is said once for all of them
    const isChange = /^\w+Changes\./.test(name);

    if (type === "boolean" && isOptional && !isChange && !/Defaults\s+to\s/.test(text)) {
      this.problems.add(
        `${name} does not say what it is by default. Add "Defaults to …" to its comment`,
      );
    } else if (
      isOptional &&
      !isChange &&
      !/Defaults\s+to\s|\b[Ww]ithout\b|\b[Bb]y default\b/.test(text)
    ) {
      this.problems.add(
        `${name} does not say what happens without it. Add "Without it, …" to its comment`,
      );
    }

    if (alternativesOf(type).some(({ type }) => type === "null") && !text.includes("`null`")) {
      this.problems.add(`${name} does not say what \`null\` does`);
    }
  }

  private renderRow(row: {
    id?: string;
    prefix?: string;
    name?: string;
    type: string;
    comment: Comment;
    label: string;
  }): string {
    const { id, prefix, name, type, comment, label } = row;

    const shownName = name
      ? `<code class="name">${prefix ? `<span>${prefix}</span>` : ""}${name}</code> `
      : "";

    return `<dt${id ? ` id="${id}"` : ""}>${shownName}${this.typeHtml(type)}${label && ` <span class="label">${label}</span>`}</dt>
<dd>${explain(comment.text || this.commentOf(type))}</dd>`;
  }

  /** What a type says about itself, for what has no comment of its own. */
  private commentOf(type: string): string {
    const declaration = this.types.get(type);

    // That of a class says what all of them are, and not this one
    return declaration?.kind === "class" ? "" : (declaration?.comment.text ?? "");
  }

  private needsComment(name: string, { text }: Comment, type = ""): void {
    if (!text && !this.commentOf(type)) {
      this.problems.add(`${name} has no comment that says what it is`);
    }
  }

  /** A type, with links to what it is made of. */
  private typeHtml(type: string): string {
    const html = this.simplify(type).replace(
      /("[^"]*"|`[^`]*`)|\b([A-Z]\w+)\b|[<>&]/g,
      (match, text: string | undefined, name: string | undefined) => {
        if (name && this.homes.has(name)) {
          return `<a href="${this.addressOf(name)}">${name}</a>`;
        }

        if (name && !WELL_KNOWN.has(name)) {
          this.problems.add(`Nobody can find out what ${name} is, because it has no page`);
        }

        return Bun.escapeHTML(text ?? match);
      },
    );

    return `<code class="type">${html}</code>`;
  }

  /** A type in the words of callers: with values instead of their name, and without names they cannot use. */
  private simplify(type: string, depth = 0): string {
    const line = type
      .replace(/\/\*\*[^]*?\*\/\s*/g, "")
      .replace(/\s+/g, " ")
      .replaceAll("; }", " }")
      .replaceAll("Uint8Array<ArrayBuffer>", "Uint8Array")
      // Any text, but editors suggest the others
      .replace("(string & Record<never, never>)", "string")
      // Nobody gives these. They only tell TypeScript that it is not the other type
      .replace(/\((\w+) & \{ \w+\?: undefined \}\)/g, "$1")
      .replace(/; \w+\?: undefined(?= \})/g, "")
      .trim();

    return line.replace(
      /"[^"]*"|`[^`]*`|\b[A-Z]\w+\b(\[\])?/g,
      (match: string, list: string | undefined) => {
        const name = list ? match.slice(0, -list.length) : match;
        const declaration = this.types.get(name);
        const values = declaration && this.types.valuesOf(name);

        if (name in shownAs) {
          return shownAs[name] + (list ?? "");
        }

        if (!declaration || declaration.kind === "class" || depth > 3) {
          return match;
        }

        if (this.types.ambiguous.has(name)) {
          this.problems.add(
            `${name} means something else in each file. Say in shownAs what to show`,
          );
        }

        const text =
          values && values.length <= FEW_VALUES
            ? values.join(" | ")
            : declaration.kind === "type" &&
                (!this.homes.has(name) || /^\([^]*\) => /.test(declaration.type))
              ? this.simplify(declaration.type, depth + 1)
              : !this.homes.has(name) && declaration.kind === "interface"
                ? `{ ${declaration.members.map(({ name, type, isOptional }) => `${name}${isOptional ? "?" : ""}: ${this.simplify(type ?? "() => unknown", depth + 1)}`).join("; ")} }`
                : undefined;

        if (text === undefined) {
          return match;
        }

        const needsBrackets = list
          ? split(text, "|").length > 1
          : line !== match && text.startsWith("(");

        return `${needsBrackets ? `(${text})` : text}${list ?? ""}`;
      },
    );
  }
}

/** The same function can be there several times, for something else each time. */
const idOf = (name: string, count: number): string => (count > 1 ? `${name}-${count}` : name);

const isPlace = (type: string): boolean => ["Box", "Point"].includes(type);

const isInternal = ({ comment }: Parameter): boolean => comment.isInternal;

function labelOf(isOptional: boolean, byDefault?: string): { label: string } {
  return {
    label: byDefault
      ? `defaults to ${markdown(byDefault).replace(/^<p>|<\/p>$/g, "")}`
      : isOptional
        ? "optional"
        : "required",
  };
}
