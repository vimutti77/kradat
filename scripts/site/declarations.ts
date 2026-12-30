/**
 * Reads the types that `bun run build` writes, with their comments.
 *
 * They are always printed in the same way, so this knows only that much of TypeScript.
 */

/** What a comment says, without its tags. */
export interface Comment {
  text: string;
  /** What `@param` says, by the names of the parameters */
  params: Map<string, string>;
  /** What `@returns` says */
  returns?: string;
  /** The code of `@example` */
  example?: string;
  isInternal: boolean;
}

export interface Parameter {
  name: string;
  type: string;
  isOptional: boolean;
  comment: Comment;
}

export interface Signature {
  parameters: Parameter[];
  returns: string;
}

export interface Member {
  name: string;
  /** The class or the interface that says it. Undefined for a type without a name */
  owner?: string;
  comment: Comment;
  isStatic: boolean;
  isOptional: boolean;
  /** Whether TypeScript lets callers set it. Nothing public should, see `structure.test.ts` */
  canChange: boolean;
  /** Of a property. Undefined for methods */
  type?: string;
  /** Of a method. Undefined for properties */
  signature?: Signature;
}

export interface Declaration {
  kind: "class" | "interface" | "type" | "function" | "const";
  name: string;
  comment: Comment;
  /** What it extends, such as `Omit<CreatePdfOptions, "tagged">` */
  parents: string[];
  /** Of classes and interfaces */
  members: Member[];
  /** What `type` or `const` stands for */
  type: string;
  /** Of functions */
  signature?: Signature;
}

/** One of the types that a value can have, with the comment in front of it */
export interface Alternative {
  type: string;
  comment: Comment;
}

/** Comments, texts and arrows are one piece, because the brackets and signs in them have no meaning */
const TOKENS = /\/\*[^]*?\*\/|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|=>|[()[\]{}<>;,|&=]/g;
const COMMENT = String.raw`\/\*\*(?:(?!\*\/)[^])*\*\/\s*`;

/** The places of a sign outside of all brackets. */
function* placesOf(sign: string, code: string): Generator<number> {
  let depth = 0;

  for (const { 0: token, index } of code.matchAll(TOKENS)) {
    if (depth === 0 && token === sign) {
      yield index;
    }

    if (["(", "[", "{", "<"].includes(token)) {
      depth++;
    } else if ([")", "]", "}", ">"].includes(token)) {
      depth--;

      if (depth === 0 && token === sign) {
        yield index;
      }
    }
  }
}

/** Divide code at a sign, but not inside of brackets. */
export function split(code: string, sign: string): string[] {
  const places = [...placesOf(sign, code)];

  return [...places, code.length]
    .map((end, i) => code.slice(i === 0 ? 0 : places[i - 1] + sign.length, end).trim())
    .filter(Boolean);
}

/** What is in the brackets that code starts with, and what comes after them. */
function unwrap(code: string, end: string): [inside: string, after: string] {
  const [place] = placesOf(end, code);

  if (place === undefined) {
    throw new Error(`"${end}" is missing in ${code.slice(0, 80)}`);
  }

  return [code.slice(1, place), code.slice(place + 1).trim()];
}

function readComment(source = ""): Comment {
  const [text, ...tags] = source
    .trim()
    .replace(/^\/\*\*|\*\/$/g, "")
    .replace(/^\s*\* ?/gm, "")
    .split(/^\s*@(?=[a-z]+\b)/m)
    .map(part => part.trim());
  const comment: Comment = { text, params: new Map(), isInternal: false };

  for (const tag of tags) {
    const [, name, about] = /^(\w+)\s*([^]*)$/.exec(tag)!;

    if (name === "param") {
      const [, param, text] = /^(\w+)\s*([^]*)$/.exec(about)!;

      comment.params.set(param, text);
    } else if (name === "returns") {
      comment.returns = about;
    } else if (name === "example") {
      comment.example = about;
    } else if (name === "internal") {
      comment.isInternal = true;
    }
  }

  return comment;
}

/** The comment that code starts with, and the code after it. */
function takeComment(code: string): [comment: Comment, code: string] {
  const [source = ""] = new RegExp(`^\\s*(?:${COMMENT})+`).exec(code) ?? [];

  // Only the last one counts, as for TypeScript
  return [readComment(source.slice(source.lastIndexOf("/**"))), code.slice(source.length).trim()];
}

/** The name for a parameter that is taken apart, such as `options` for `{ at, size }: AddPageOptions`. */
function nameFor(type: string): string {
  const [name] = /^\w+$/.exec(type) ?? ["Options"];

  return name.endsWith("Options") ? "options" : name[0].toLowerCase() + name.slice(1);
}

function readParameter(source: string): Parameter {
  const [comment, code] = takeComment(source);
  const isList = code.startsWith("[");
  const [, name, afterName] = /^(?:\.\.\.)?(\w+)([^]*)$/.exec(code) ?? [];
  const rest = afterName ?? unwrap(code, isList ? "]" : "}")[1];
  const type = rest.replace(/^\??:\s*/, "");

  return {
    name: name ?? (isList ? "values" : nameFor(type)),
    type,
    isOptional: rest.startsWith("?"),
    comment,
  };
}

/** Types that mean nothing without what is in their brackets. Our own have a default for it */
const NEEDS_BRACKETS = /^(?:Iterable|Iterator|Partial|Promise|Readonly|ReadonlyArray)$/;

/**
 * Read `(a: string): number`, or the same with an arrow. Undefined if it is something else. For readers,
 * `<T extends Canvas>(canvas: T)` is `(canvas: Canvas)`, and `FieldChanges<T>` is `FieldChanges`.
 */
function readSignature(code: string): Signature | undefined {
  if (code.startsWith("<")) {
    const [names, rest] = unwrap(code, ">");

    return readSignature(
      split(names, ",").reduce((all, item) => {
        const [, name, limit = "unknown"] = /^(\w+)(?: extends ([^]+))?$/.exec(item)!;

        return all
          .replaceAll(new RegExp(`\\bExtract<(\\w+), \\{[^{}]*\\b${name};?\\s*\\}>`, "g"), "$1")
          .replaceAll(new RegExp(`\\b(\\w+)<${name}>`, "g"), (match, type: string) =>
            NEEDS_BRACKETS.test(type) ? match : type,
          )
          .replaceAll(new RegExp(`\\b${name}\\b`, "g"), () => limit);
      }, rest),
    );
  }

  if (!code.startsWith("(")) {
    return undefined;
  }

  const [parameters, rest] = unwrap(code, ")");
  const [, returns] = /^(?::|=>)\s*([^]+)$/.exec(rest) ?? [];

  return returns ? { parameters: split(parameters, ",").map(readParameter), returns } : undefined;
}

/**
 * What callers can give for something that can be left out. That it can be `undefined` too says nothing new, and which
 * kinds of fields have it is in its comment. See `FieldChanges`
 */
const typeOfOption = (type: string): string =>
  type
    .replace(/\s*\| undefined$/, "")
    .replace(/^OnlyFor<[^]*, T, ([^]*)>$/, "$1")
    .replace(/^ValueFor<T>$/, "string | boolean | readonly string[] | null");

function readMember(source: string): Member | undefined {
  const [comment, code] = takeComment(source);
  const [, modifiers, name, mark, rest] =
    /^((?:(?:private|protected|static|readonly|abstract|get|set) )*)(\[Symbol\.\w+\]|"[^"]+"|\w+)(\??)([^]*)$/.exec(
      code,
    )!;
  const has = (modifier: string): boolean => modifiers.split(" ").includes(modifier);

  if (has("private") || has("protected") || comment.isInternal) {
    return undefined;
  }

  const common = {
    name: name.replaceAll('"', ""),
    comment,
    isStatic: has("static"),
    isOptional: mark === "?",
  };

  if (has("set")) {
    const { parameters } = readSignature(`${rest}: void`)!;

    return { ...common, canChange: true, type: parameters[0].type };
  }

  if (has("get")) {
    return { ...common, canChange: false, type: rest.replace(/^\(\):\s*/, "") };
  }

  const signature = readSignature(name === "constructor" ? `${rest}: void` : rest);

  if (signature) {
    return { ...common, canChange: false, signature };
  }

  const type = rest.replace(/^\s*[:=]\s*/, "").replace(/^\|\s*/, "");

  return {
    ...common,
    canChange: !has("readonly"),
    type: common.isOptional ? typeOfOption(type) : type,
  };
}

/** Read what is in the braces of a class, an interface or a type. */
function readMembers(body: string, owner?: string): Member[] {
  const members: Member[] = [];

  for (const source of split(body, ";")) {
    const found = readMember(source);

    // What is `never` or `undefined` cannot be given. It only tells types apart
    if (!found || found.type === "never" || found.type === "undefined") {
      continue;
    }

    const member = { ...found, owner };

    // A property with code for reading and for setting it is there twice
    const other = members.find(
      ({ name, type, isStatic }) =>
        name === member.name && type && member.type && isStatic === member.isStatic,
    );

    if (other) {
      other.canChange ||= member.canChange;
    } else {
      members.push(member);
    }
  }

  return members;
}

/** All types and functions of a file, also those that only the file itself uses. */
export function readDeclarations(file: string): Declaration[] {
  const code = file.replaceAll("\r\n", "\n");
  const starts = code.matchAll(
    new RegExp(
      `(${COMMENT})?^(?:export )?(?:declare )?(?:abstract )?(class|interface|type|function|const) (\\w+)`,
      "gm",
    ),
  );

  return [...starts].map(({ 0: start, 1: source, 2: kind, 3: name, index }): Declaration => {
    const isObject = kind === "class" || kind === "interface";
    const after = code.slice(index + start.length);
    const [parameters, rest] = isObject && after.startsWith("<") ? unwrap(after, ">") : ["", after];
    const common = { name, comment: readComment(source), parents: [], members: [], type: "" };

    if (isObject) {
      const [open] = placesOf("{", rest);
      const [body] = unwrap(rest.slice(open), "}");
      const [, parents = ""] =
        /\bextends ([^]+?)(?: implements |$)/.exec(rest.slice(0, open).trim()) ?? [];

      // The `T` of a class says nothing to readers. It can be all that it is limited to
      const limits = new Map(
        split(parameters, ",").map(item => {
          const [, parameter, limit = "unknown"] = /^(\w+)(?: extends ([^=]+))?/.exec(item)!;

          return [parameter, limit.trim()];
        }),
      );
      const members = readMembers(body, name).map(member => ({
        ...member,
        type: member.type?.replace(/\b[A-Z]\w*\b/g, word => limits.get(word) ?? word),
      }));

      // `PdfLink` extends `PdfAnnotation<"Link">`, which is that class for readers
      const names = split(parents, ",").map(parent =>
        kind === "class" ? parent.replace(/<[^]*>$/, "") : parent,
      );

      return { ...common, kind, parents: names, members };
    }

    const [end] = placesOf(";", rest);
    const type = rest.slice(0, end).replace(/^\s*[:=]\s*/, "");
    const signature = kind === "type" ? undefined : readSignature(type);

    return signature
      ? { ...common, kind: "function", signature }
      : { ...common, kind: kind as "type" | "const", type };
  });
}

/** Divide a type such as `"a" | "b"`. Comments stand in front of the sign that joins them. */
export function alternativesOf(type: string): Alternative[] {
  let next = "";

  return split(type, "|").flatMap((part): Alternative[] => {
    const [comment, code] = takeComment(`${next}${part}`);
    const [after = ""] = new RegExp(`${COMMENT}$`).exec(`${code}\n`) ?? [];

    next = after;

    const own = code.slice(0, code.length - after.trim().length).trim();

    return own ? [{ type: own, comment }] : [];
  });
}

/** Looks up what types are made of. */
export class Types {
  /** Names that mean something else in each file. Of these, only the first is known */
  readonly ambiguous = new Set<string>();
  private readonly all = new Map<string, Declaration>();

  /**
   * @param known What comes first, whatever has the same name elsewhere
   * @param others What the known ones can be made of
   */
  constructor(known: Iterable<Declaration>, others: Iterable<Declaration> = []) {
    for (const declaration of known) {
      this.all.set(declaration.name, declaration);
    }

    const names = new Set(this.all.keys());

    for (const declaration of others) {
      const { name } = declaration;

      if (!this.all.has(name)) {
        this.all.set(name, declaration);
      } else if (!names.has(name)) {
        this.ambiguous.add(name);
      }
    }
  }

  get(name: string): Declaration | undefined {
    return this.all.get(name);
  }

  /**
   * What an object of this type has: its own members first, and then those that it takes from others.
   * Undefined if it is a class or no object.
   */
  membersOf(type: string): Member[] | undefined {
    const parts = split(type, "&");

    if (parts.length > 1) {
      const members = parts.map(part => this.membersOf(part));

      return members.includes(undefined) ? undefined : withoutDoubles(members.flatMap(own => own!));
    }

    if (type.startsWith("{") && placesOf("|", type).next().done) {
      return readMembers(unwrap(type, "}")[0]);
    }

    const [, helper, list] = /^(Omit|Pick|Partial|Readonly|Required)<([^]*)>$/.exec(type) ?? [];

    if (helper) {
      const [of, keys = ""] = split(list, ",");
      const names = alternativesOf(keys).map(({ type }) => type.slice(1, -1));
      const members = this.membersOf(of);

      return members
        ?.filter(
          ({ name }) =>
            (helper !== "Omit" || !names.includes(name)) &&
            (helper !== "Pick" || names.includes(name)),
        )
        .map(member => ({
          ...member,
          isOptional: helper === "Partial" || (helper !== "Required" && member.isOptional),
        }));
    }

    const declaration = this.get(type);

    if (declaration?.kind === "type") {
      return this.membersOf(declaration.type);
    }

    if (declaration?.kind !== "interface") {
      return undefined;
    }

    return withoutDoubles([
      ...declaration.members,
      ...declaration.parents.flatMap(parent => this.membersOf(parent) ?? []),
    ]);
  }

  /** The values of a type such as `"a" | "b"`, also of `keyof typeof SIZES`. Undefined if it has others. */
  valuesOf(name: string): string[] | undefined {
    const declaration = this.get(name);

    if (declaration?.kind !== "type") {
      return undefined;
    }

    const [, table] = /^keyof typeof (\w+)$/.exec(declaration.type) ?? [];

    if (table) {
      return this.membersOf(this.get(table)!.type)!.map(({ name }) => `"${name}"`);
    }

    const values = alternativesOf(declaration.type).map(({ type }) =>
      /^(?:"[^"]*"|\d+|true|false)$/.test(type) ? [type] : this.valuesOf(type),
    );

    return values.includes(undefined) ? undefined : values.flatMap(value => value!);
  }
}

/** What comes first counts, because types can say something else about what they take from others. */
function withoutDoubles(members: readonly Member[]): Member[] {
  const names = new Set<string>();

  return members.filter(({ name }) => !names.has(name) && names.add(name));
}
