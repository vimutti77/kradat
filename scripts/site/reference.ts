/**
 * Makes the pages that say what each function takes and gives, from the types and the comments of the code.
 *
 * What has no comment is a problem, and so is an option for yes or no that does not say what it is by default.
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
      ...["protectPdf", "unprotectPdf", "flattenPdf", "redact", "saveSignedPdf", "PdfDocument"],
      ...["PdfInfo", "getInfoEntry", "setInfoEntry"],
      ...["addXmp", "readXmpProperties", "setXmpProperties"],
      ...["getBookmarks", "addBookmark", "setBookmark", "removeBookmark", "PdfBookmark"],
      ...["getAttachments", "getAttachment", "addAttachment", "removeAttachment", "PdfAttachment"],
      ...["getLayers", "getLayer", "addLayer", "flattenLayers", "PdfLayer"],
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
      "Files, and what they have besides their pages. Guide: [Documents and pages](../docs/documents.md)",
  },
  {
    id: "page",
    order: ["addPage", "removePage", "movePage", "PdfPage", "PageLabels", "mm", "inch"],
    name: "Page",
    files: ["kradat/document/page"],
    title: "addPage and PdfPage: size, rotation and boxes of PDF pages",
    description:
      "Every function and property of PDF pages, with types and defaults: add, move and remove pages, their size, rotation, boxes and numbers.",
    intro:
      "Pages are in `pdf.pages`, and `addPage()` gives a new one. Guide: [Documents and pages](../docs/documents.md)",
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
    files: ["kradat/graphics/", "kradat/document/draw-page", "svg/"],
    title: "drawText, drawImage and drawTable: draw on PDF pages",
    description:
      "Every function and option for drawing on PDF pages, with types and defaults: text, images, rectangles, lines, SVG paths, stamps and groups.",
    intro:
      "Text, images and shapes. `drawSvg()` and `loadSvg()` are in the package `@kradat/svg`. Guide: [Drawing](../docs/drawing.md)",
  },
  {
    id: "reading",
    order: [
      ...["readText", "findText", "getTextIn", "PageText"],
      ...["readImages", "saveImage", "PageImage"],
    ],
    name: "Reading",
    files: [
      "kradat/text/",
      "kradat/graphics/page-image",
      "kradat/graphics/image-file",
      "kradat/graphics/save-image",
    ],
    title: "readText, findText and readImages: extract text and images from PDF pages",
    description:
      "Every function and option for reading PDF pages, with types and defaults: text, lines, positions, fonts, search, and images as files.",
    intro:
      "Text and images that pages have already. Guide: [Reading text](../docs/reading-text.md)",
  },
  {
    id: "annotations",
    order: [
      ...["getAnnotations", "addLink", "setLinkTarget", "addMarkup", "addNote", "addReply"],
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
      "What lies on top of a page, such as links and comments. Guide: [Links and comments](../docs/annotations.md)",
  },
  {
    id: "forms",
    order: [
      ...["fillForm", "readFormValues", "setFormFonts", "flattenForm", "readFdf"],
      ...["getFields", "getField", "getTextField", "getCheckbox", "getRadioGroup"],
      ...["getDropdown", "getListField", "getButton", "getSignatureField"],
      ...["addTextField", "addCheckbox", "addRadioGroup"],
      ...["addDropdown", "addListField", "addButton", "addSignatureField"],
      ...["setFieldStyle", "setButtonAction", "setFieldLook", "flattenField", "removeField"],
      "PdfField",
      "PdfTextField",
      "PdfCheckbox",
      "PdfRadioGroup",
      "PdfDropdown",
      "PdfListField",
      "PdfPushButton",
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
      ...["readWoff2", "createStaticFont", "readAxes"],
    ],
    name: "Fonts",
    files: ["kradat/fonts/", "woff2/", "variable-fonts/"],
    title: "loadFont: fonts for PDF files",
    description:
      "Every function and option for fonts, with types and defaults: font files, the 14 standard fonts, measures, and which letters a font has.",
    intro:
      "What to write with. `readWoff2()` is in the package `@kradat/woff2`, and `createStaticFont()` and `readAxes()` are in `@kradat/variable-fonts`. Guide: [Fonts](../docs/drawing.md#fonts)",
  },
  {
    id: "errors",
    order: ["PdfError"],
    name: "Errors",
    files: ["kradat/syntax/errors"],
    title: "PdfError: all error codes, and what they mean",
    description: "The codes of PdfError, such as invalid-file, password and missing-glyph.",
    intro:
      "What a caller can cause. Guide: [What is no reason to stop](../docs/documents.md#what-is-no-reason-to-stop)",
  },
  {
    id: "signing",
    order: [
      "sign",
      "readP12",
      "createSigner",
      "readCertificates",
      "checkSignatures",
      "isSameCertificate",
      "Certificate",
    ],
    name: "Signing",
    files: ["sign/"],
    title: "@kradat/sign: sign PDF files, and check signatures",
    description:
      "Every function and option of @kradat/sign, with types and defaults: sign, checkSignatures, readP12, createSigner and timestamps.",
    intro: "The package `@kradat/sign`. Guide: [Signatures](../docs/signatures.md)",
  },
  {
    id: "standards",
    order: ["verifyStandards"],
    name: "Standards",
    files: ["standards/"],
    title: "@kradat/standards: make PDF/A and PDF/UA documents",
    description:
      "The function verifyStandards() of @kradat/standards, with types and options: make PDF/A and PDF/UA files, and find out what they do not allow.",
    intro:
      "The package `@kradat/standards`. Guides: [PDF/A](../docs/pdf-a.md) and [Tags for screen readers](../docs/accessibility.md)",
  },
  {
    id: "plugins",
    order: ["harfbuzz", "thaiBreak"],
    name: "Plugins",
    files: ["kradat/plugins/", "kradat/fonts/shaping", "plugin-harfbuzz/", "plugin-thai-break/"],
    title: "PdfPlugin: writing systems and image formats",
    description:
      "The plugins of Kradat and their options, and what a plugin of your own can add: words, glyphs and image formats.",
    intro:
      "For the option `plugins` of `loadPdf()` and `createPdf()`. `harfbuzz()` is in the package `@kradat/plugin-harfbuzz`, and `thaiBreak()` in `@kradat/plugin-thai-break`. A plugin of your own is a [PdfPlugin](plugins.md#PdfPlugin).",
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
      "For what the functions do not cover. You need to know how PDF files are made (ISO 32000).",
  },
];

/** What is public, but only for Kradat itself. */
const notDocumented = new Set([
  // The parts of it that keep the file and its objects together
  ...["source", "security", "create", "open", "isNew", "size", "changes", "tidy", "generation"].map(
    name => `ObjectStore.${name}`,
  ),
  ...["ObjectStore.rebase", "ObjectStore.reserve"],
  // From `pdf.objects.ref()`, which has only one for each object
  ...["PdfRef.constructor", "PdfRef.document"],
  "PdfError.name",
]);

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
    ["TextField", "Checkbox", "RadioGroup", "Dropdown", "ListField", "PushButton"].map(kind => [
      `Pdf${kind}`,
      "field",
    ]),
  ),
  PdfSignatureField: "field",
};

const variableOf = (name: string): string =>
  variables[name] ?? name.replace(/^Pdf/, "").replace(/^[A-Z]/, letter => letter.toLowerCase());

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

      if (kind === "class") {
        members
          .filter(({ canChange }) => canChange)
          .forEach(({ type = "", takes = type }) => this.addInputs(takes));
      }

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
    for (const [name] of type.matchAll(/\b[A-Z]\w+/g)) {
      const declaration = this.types.get(name);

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
      ...known.map(parent => `<p>It also has everything that ${this.typeHtml(parent)} has.</p>`),
      ...(items
        ? [
            `<p>Go through it with <code>for … of</code>. That gives ${this.typeHtml(items.returns.replace(/^Iterator<(.*)>$/, "$1"))}.</p>`,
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
            ...properties.map(member =>
              this.renderRow({
                id: `${name}.${member.name}`,
                name: nameOf(member),
                type: member.type!,
                takes: member.takes,
                comment: member.comment,
                label: member.canChange ? CAN_CHANGE : "",
              }),
            ),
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
            `<div class="returns">Gives ${this.typeHtml(returns)}${comment.returns ? explain(comment.returns) : ""}</div>`,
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
    // Boxes and points are the same everywhere
    const members = isPlace(type) || type in shownAs ? undefined : this.types.membersOf(type);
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
      ...(members ? this.renderMembers(type, members, { prefix: `${name}.`, isInput: true }) : []),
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

          if (
            isInput &&
            isOptional &&
            type === "boolean" &&
            !/Defaults\s+to\s/.test(comment.text)
          ) {
            this.problems.add(
              `${fullName} does not say what it is by default. Add "Defaults to …" to its comment`,
            );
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

  private renderRow(row: {
    id?: string;
    prefix?: string;
    name?: string;
    type: string;
    takes?: string;
    comment: Comment;
    label: string;
  }): string {
    const { id, prefix, name, type, takes, comment, label } = row;

    const shownName = name
      ? `<code class="name">${prefix ? `<span>${prefix}</span>` : ""}${name}</code> `
      : "";

    return `<dt${id ? ` id="${id}"` : ""}>${shownName}${this.typeHtml(type)}${label && ` <span class="label">${label}</span>`}</dt>
<dd>${explain(comment.text || this.commentOf(type))}${takes ? `<p>Set it to ${this.typeHtml(takes)}</p>` : ""}</dd>`;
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
      (match, text: string | undefined, name: string | undefined) =>
        name && this.homes.has(name)
          ? `<a href="${this.addressOf(name)}">${name}</a>`
          : Bun.escapeHTML(text ?? match),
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
                (!this.homes.has(name) || declaration.type.startsWith("("))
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

const CAN_CHANGE = '<span title="You can change it">✎</span>';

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
