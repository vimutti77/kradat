/** Metadata as XML, which stands next to the information dictionary (ISO 32000-1, 14.3.2). */

import { element, elementsIn, parseXml, textOf, writeXml, type XmlElement } from "./xml";

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";

const NAMESPACES: Record<string, string> = {
  dc: "http://purl.org/dc/elements/1.1/",
  pdf: "http://ns.adobe.com/pdf/1.3/",
  xmp: "http://ns.adobe.com/xap/1.0/",
  pdfaid: "http://www.aiim.org/pdfa/ns/id/",
  pdfaExtension: "http://www.aiim.org/pdfa/ns/extension/",
  pdfaSchema: "http://www.aiim.org/pdfa/ns/schema#",
  pdfaProperty: "http://www.aiim.org/pdfa/ns/property#",
};

/** Those that ISO 19005-3 knows (6.6.2.3.1), from the XMP Specification of 2005 */
const PREDEFINED = new Set([
  RDF,
  ...Object.values(NAMESPACES),
  "http://ns.adobe.com/xap/1.0/rights/",
  "http://ns.adobe.com/xap/1.0/mm/",
  "http://ns.adobe.com/xap/1.0/bj/",
  "http://ns.adobe.com/xap/1.0/t/pg/",
  "http://ns.adobe.com/xmp/1.0/DynamicMedia/",
  "http://ns.adobe.com/photoshop/1.0/",
  "http://ns.adobe.com/camera-raw-settings/1.0/",
  "http://ns.adobe.com/tiff/1.0/",
  "http://ns.adobe.com/exif/1.0/",
  "http://ns.adobe.com/exif/1.0/aux/",
]);

/** How a property is stored: as text, as one text for each language, or as a list */
type Kind = "text" | "Alt" | "Seq" | "Bag";

/** A property such as `dc:title`, with the usual prefix of its namespace. */
export interface XmpProperty {
  name: `${string}:${string}`;
  kind: Kind;
  /** What its prefix stands for, if that is none of those above */
  namespace?: string;
}

/** The value of a property: a string, or a list of strings, such as all authors of a document. */
export type XmpValue = string | readonly string[];

/** Properties that are not a part of XMP, but of a standard such as Factur-X. */
export interface PropertySet {
  /**
   * The namespace, which identifies the standard, such as
   * `urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#`
   */
  namespace: string;
  /** A short name for the namespace, which the standard defines, such as `fx` */
  prefix: string;
  /** What the properties are for. PDF/A requires this */
  description: string;
  /**
   * The properties by their names, such as `{ DocumentType: "INVOICE" }`. Each is a string, or a
   * list of strings. Properties that are `undefined` stay as they are, and `null` removes one
   */
  values: Readonly<Record<string, XmpValue | null | undefined>>;
}

/** The namespaces that are declared on an element, by prefix */
type Scope = ReadonlyMap<string, string>;

function scopeOf({ attributes }: XmlElement, outer: Scope): Scope {
  const scope = new Map(outer);

  for (const [name, value] of attributes) {
    if (name === "xmlns" || name.startsWith("xmlns:")) {
      scope.set(name.slice(6), value);
    }
  }

  return scope;
}

/** The prefix of a name, which can be empty, and what comes after it. */
const partsOf = (name: string): [prefix: string, local: string] => {
  const at = name.indexOf(":");

  return [name.slice(0, Math.max(at, 0)), name.slice(at + 1)];
};

/** Whether Kradat writes the properties of a namespace itself, so that nobody else should, also not with another prefix */
export const isOurNamespace = (namespace: string): boolean =>
  [RDF, ...Object.values(NAMESPACES)].includes(namespace);

export const isOurPrefix = (prefix: string): boolean =>
  Object.hasOwn(NAMESPACES, prefix) || ["rdf", "x", "xml", "xmlns"].includes(prefix);

const namespaceOf = (prefix: string): string => (prefix === "rdf" ? RDF : NAMESPACES[prefix]);

/** What a name in the file means, whatever prefix the file uses. */
function meaningOf(name: string, scope: Scope): string {
  const [prefix, local] = partsOf(name);

  return `${scope.get(prefix) ?? NAMESPACES[prefix]} ${local}`;
}

/** The same for one that somebody looks for. */
function wantedName(name: string, namespace?: string): string {
  const [prefix, local] = name.split(":");

  return `${namespace ?? namespaceOf(prefix)} ${local}`;
}

const isNamed = (name: string, scope: Scope, wanted: string, namespace?: string): boolean =>
  meaningOf(name, scope) === wantedName(wanted, namespace);

/** What a property says. Both are undefined if it is more than texts */
interface Content {
  /** What PDF/A calls it (ISO 19005-3, 6.6.2.3.3) */
  type?: "Text" | "seq Text" | "bag Text" | "Lang Alt";
  value?: XmpValue;
  /** Whether the file says more, which would be gone: its language, the same in others, or that it is an address */
  hasMore?: boolean;
}

/**
 * The text of an element, or undefined if it is more than that. The parts of a structure can be attributes, as Adobe
 * writes them: `<rdf:li stEvt:action="saved"/>`. An address can be one too (XMP Specification, part 1, 7.5 and 7.9.2)
 */
function simpleText(node: XmlElement, scope: Scope): string | undefined {
  // What says something about the text itself, such as its language
  const isAbout = (name: string) =>
    /^xml(?:ns)?(?::|$)/.test(name) || (scope.get(name.split(":")[0]) ?? "") === RDF;

  const text = textOf(node);

  if (
    elementsIn(node).length > 0 ||
    (text.trim() === "" && ![...node.attributes.keys()].every(isAbout))
  ) {
    return undefined;
  }

  return linkIn(node, scope) ?? text;
}

/** An address that is the value of a property. */
const linkIn = ({ attributes }: XmlElement, scope: Scope): string | undefined =>
  [...attributes].find(([name]) => isNamed(name, scope, "rdf:resource"))?.[1];

const saysMore = (node: XmlElement, scope: Scope): boolean =>
  linkIn(node, scope) !== undefined || node.attributes.has("xml:lang");

/** What an element says: a text, or a list, or a text in several languages. */
function contentOf(property: XmlElement, scope: Scope): Content {
  const [list, ...others] = elementsIn(property);

  if (!list) {
    const text = simpleText(property, scope);

    return text === undefined
      ? {}
      : { type: "Text", value: text.trim(), hasMore: saysMore(property, scope) };
  }

  const inner = scopeOf(list, scope);
  const kind = (["Alt", "Seq", "Bag"] as const).find(name =>
    isNamed(list.name, inner, `rdf:${name}`),
  );
  const items = elementsIn(list);
  const texts = items.flatMap(item => simpleText(item, scopeOf(item, inner)) ?? []);

  if (!kind || others.length > 0 || texts.length < items.length) {
    return {};
  }

  if (kind === "Alt") {
    // The default language, if there are several
    const main = items.findIndex(item => item.attributes.get("xml:lang") === "x-default");

    return { type: "Lang Alt", value: texts[Math.max(0, main)] ?? "", hasMore: true };
  }

  return {
    type: kind === "Seq" ? "seq Text" : "bag Text",
    value: texts,
    hasMore: items.some(item => saysMore(item, scopeOf(item, inner))),
  };
}

/** With its own namespaces, so that it means the same wherever it stands. */
function elementFor({ name, kind, namespace }: XmpProperty, values: string[]): XmlElement {
  const [prefix] = name.split(":");
  const items = values.map(value =>
    element("rdf:li", kind === "Alt" ? { "xml:lang": "x-default" } : {}, [value]),
  );

  return element(
    name,
    { [`xmlns:${prefix}`]: namespace ?? NAMESPACES[prefix] },
    kind === "text" ? values : [element(`rdf:${kind}`, { "xmlns:rdf": RDF }, items)],
  );
}

interface Description {
  node: XmlElement;
  scope: Scope;
}

export class Xmp {
  private constructor(
    private readonly root: XmlElement,
    private readonly rdf: XmlElement,
    private readonly rdfScope: Scope,
  ) {}

  /** Read the XML. Gives an empty document if there is no metadata in it. */
  static parse(source: string): Xmp {
    const root = parseXml(source);
    const found = root && findRdf(root, new Map());

    if (root && found) {
      return new Xmp(root, found.node, found.scope);
    }

    const rdf = element("rdf:RDF", { "xmlns:rdf": RDF });

    return new Xmp(
      element("x:xmpmeta", { "xmlns:x": "adobe:ns:meta/" }, [rdf]),
      rdf,
      new Map([["rdf", RDF]]),
    );
  }

  /** The values of a property, or undefined if the metadata does not have it. */
  get({ name, kind, namespace }: XmpProperty): string[] | undefined {
    for (const { node, scope } of this.descriptions()) {
      for (const [key, value] of node.attributes) {
        if (isNamed(key, scope, name, namespace)) {
          return [value];
        }
      }

      const property = elementsIn(node).find(child =>
        isNamed(child.name, scopeOf(child, scope), name, namespace),
      );

      if (property) {
        const items = elementsIn(property).flatMap(elementsIn);

        if (items.length === 0) {
          return [textOf(property).trim()];
        }

        // The default language, if there are several
        const main =
          items.find(item => item.attributes.get("xml:lang") === "x-default") ?? items[0];

        return (kind === "Alt" ? [main] : items).map(textOf);
      }
    }

    return undefined;
  }

  /** Set the values of a property, or remove it. */
  set(property: XmpProperty, values: string[] | undefined): void {
    this.replace([[property, values]]);
  }

  /**
   * Set some properties, or remove them. They stay in their places, so that nothing changes in the file if the values are
   * the same. All at once, because each time takes a look at everything that is there.
   */
  private replace(changes: ReadonlyArray<[XmpProperty, string[] | undefined]>): void {
    const left = new Map(
      changes.map(([property, values]) => [
        wantedName(property.name, property.namespace),
        values && elementFor(property, values),
      ]),
    );

    for (const { node, scope } of this.descriptions()) {
      for (const key of [...node.attributes.keys()]) {
        if (left.has(meaningOf(key, scope))) {
          node.attributes.delete(key);
        }
      }

      node.children = node.children.flatMap(child => {
        const name = typeof child === "string" ? "" : meaningOf(child.name, scopeOf(child, scope));

        if (!left.has(name)) {
          return [child];
        }

        const next = left.get(name);

        // Damaged files can have it several times
        left.set(name, undefined);

        return next ? [next] : [];
      });
    }

    for (const added of left.values()) {
      if (added) {
        this.add(added);
      }
    }
  }

  /**
   * All properties of a namespace.
   *
   * @param leaveOut Hears of those that are more than texts, such as the history of a file
   */
  getAll(namespace: string, leaveOut?: (name: string) => void): Record<string, XmpValue> {
    const found: Record<string, XmpValue> = {};

    for (const [name, { value }] of this.contentsIn(namespace)) {
      if (value === undefined) {
        leaveOut?.(name);
      } else {
        found[name] = value;
      }
    }

    return found;
  }

  /** What the properties of a namespace say, by their names. The first one counts if there are several */
  private contentsIn(namespace: string): Map<string, Content> {
    const found = new Map<string, Content>();
    const add = (name: string, content: Content) => {
      const [, local] = partsOf(name);

      if (!found.has(local)) {
        found.set(local, content);
      }
    };

    for (const { node, scope } of this.descriptions()) {
      const isOwn = (name: string, inner: Scope) => {
        const [prefix] = partsOf(name);

        return (inner.get(prefix) ?? NAMESPACES[prefix]) === namespace;
      };

      for (const [name, value] of node.attributes) {
        if (isOwn(name, scope)) {
          add(name, { type: "Text", value });
        }
      }

      for (const child of elementsIn(node)) {
        const inner = scopeOf(child, scope);

        if (isOwn(child.name, inner)) {
          add(child.name, contentOf(child, inner));
        }
      }
    }

    return found;
  }

  /**
   * Remove all properties of a namespace, and what the file says about them.
   *
   * @param kept Names of those that stay
   */
  removeAll(namespace: string, kept: readonly string[] = []): void {
    const names = [...this.contentsIn(namespace).keys()].filter(name => !kept.includes(name));

    if (names.length > 0 && kept.length === 0) {
      const list = this.schemas();

      list.children = list.children.filter(
        item => typeof item === "string" || !describes(item, namespace),
      );
    }

    this.replace(names.map(name => [{ name: `any:${name}`, kind: "text", namespace }, undefined]));
  }

  /** Set some properties of a namespace, and say in the file what they are. */
  setAll(set: PropertySet & { values: Readonly<Record<string, XmpValue | null>> }): void {
    const { namespace, prefix, description, values } = set;
    const before = this.contentsIn(namespace);

    this.replace(
      Object.entries(values).flatMap(
        ([name, value]): Array<[XmpProperty, string[] | undefined]> => {
          const known = before.get(name);

          if (known?.hasMore && JSON.stringify(known.value) === JSON.stringify(value)) {
            return [];
          }

          const isList = Array.isArray(value);
          const kind = isList ? (known?.type === "bag Text" ? "Bag" : "Seq") : "text";

          return [
            [
              { name: `${prefix}:${name}`, kind, namespace },
              value === null ? undefined : [value].flat(),
            ],
          ];
        },
      ),
    );

    this.describe(namespace, prefix, description);
  }

  /**
   * Say what the properties are that programs have added, if the file does not do that.
   *
   * @returns Those that are more than texts, which cannot be said in a few words
   */
  describeOthers(): string[] {
    const others = new Map<string, string>();
    const difficult: string[] = [];

    for (const { node, scope } of this.descriptions()) {
      const names = [
        ...[...node.attributes.keys()].map(name => ({ name, inner: scope, isText: true })),
        ...elementsIn(node).map(child => ({
          name: child.name,
          inner: scopeOf(child, scope),
          isText: contentOf(child, scopeOf(child, scope)).type !== undefined,
        })),
      ];

      for (const { name, inner, isText } of names) {
        const [prefix, local] = name.split(":");
        const namespace = inner.get(prefix);

        if (
          local === undefined ||
          prefix === "xmlns" ||
          namespace === undefined ||
          PREDEFINED.has(namespace) ||
          elementsIn(this.schemas()).some(schema => describes(schema, namespace))
        ) {
          continue;
        }

        if (isText) {
          others.set(namespace, prefix);
        } else {
          difficult.push(name);
        }
      }
    }

    for (const [namespace, prefix] of others) {
      this.describe(namespace, prefix, `Properties of ${namespace}`);
    }

    return difficult;
  }

  /** Add an entry to the extension schemas (ISO 19005-3, 6.6.2.3), or replace it. */
  private describe(namespace: string, prefix: string, description: string): void {
    const resource = (name: string, entries: Record<string, XmlElement["children"]>) =>
      element(
        "rdf:li",
        { "rdf:parseType": "Resource" },
        Object.entries(entries).map(([key, children]) => element(`${name}:${key}`, {}, children)),
      );
    const schema = resource("pdfaSchema", {
      schema: [description],
      namespaceURI: [namespace],
      prefix: [prefix],
      property: [
        element(
          "rdf:Seq",
          {},
          [...this.contentsIn(namespace)].map(([name, { type = "Text" }]) =>
            resource("pdfaProperty", {
              name: [name],
              valueType: [type],
              category: ["external"],
              description: [name],
            }),
          ),
        ),
      ],
    });

    for (const name of ["pdfaSchema", "pdfaProperty"]) {
      schema.attributes.set(`xmlns:${name}`, NAMESPACES[name]);
    }

    schema.attributes.set("xmlns:rdf", RDF);

    const list = this.schemas();
    const isOld = (item: XmlElement | string) =>
      typeof item !== "string" && describes(item, namespace);
    const at = list.children.findIndex(isOld);

    // In its place, as in `set()`
    list.children = list.children.filter(item => !isOld(item));
    list.children.splice(at === -1 ? list.children.length : at, 0, schema);
  }

  /** The list of what the file says about its properties. A file can have only one */
  private schemas(): XmlElement {
    for (const { node, scope } of this.descriptions()) {
      const found = elementsIn(node).find(child =>
        isNamed(child.name, scopeOf(child, scope), "pdfaExtension:schemas"),
      );
      const list = found && elementsIn(found)[0];

      if (list) {
        return list;
      }
    }

    const list = element("rdf:Bag", { "xmlns:rdf": RDF });

    this.add(
      element("pdfaExtension:schemas", { "xmlns:pdfaExtension": NAMESPACES.pdfaExtension }, [list]),
    );

    return list;
  }

  private add(property: XmlElement): void {
    const [description] = this.descriptions();

    if (description) {
      description.node.children.push(property);
    } else {
      this.rdf.children.push(
        element("rdf:Description", { "xmlns:rdf": RDF, "rdf:about": "" }, [property]),
      );
    }
  }

  toString(): string {
    return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>\n${writeXml(this.root)}\n<?xpacket end="w"?>`;
  }

  private descriptions(): Description[] {
    return elementsIn(this.rdf)
      .map(node => ({ node, scope: scopeOf(node, this.rdfScope) }))
      .filter(({ node, scope }) => isNamed(node.name, scope, "rdf:Description"));
  }
}

/** Whether an entry of the list is about the properties of a namespace. */
const describes = (node: XmlElement, namespace: string): boolean =>
  [...node.attributes].some(
    ([name, value]) => name.endsWith(":namespaceURI") && value === namespace,
  ) ||
  (node.name.endsWith(":namespaceURI") && textOf(node).trim() === namespace) ||
  elementsIn(node).some(child => describes(child, namespace));

function findRdf(node: XmlElement, outer: Scope): Description | undefined {
  const scope = scopeOf(node, outer);

  if (isNamed(node.name, scope, "rdf:RDF")) {
    return { node, scope };
  }

  for (const child of elementsIn(node)) {
    const found = findRdf(child, scope);

    if (found) {
      return found;
    }
  }

  return undefined;
}
