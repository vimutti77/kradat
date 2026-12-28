/** Metadata as XML, which stands next to the information dictionary (ISO 32000-1, 14.3.2). */

import { element, elementsIn, parseXml, textOf, writeXml, type XmlElement } from "./xml";

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";

const NAMESPACES: Record<string, string> = {
  dc: "http://purl.org/dc/elements/1.1/",
  pdf: "http://ns.adobe.com/pdf/1.3/",
  xmp: "http://ns.adobe.com/xap/1.0/",
};

/** How a property is stored: as text, as one text for each language, or as a list */
type Kind = "text" | "Alt" | "Seq" | "Bag";

/** A property such as `dc:title`, with the usual prefix of its namespace. */
export interface XmpProperty {
  name: `${"dc" | "pdf" | "xmp"}:${string}`;
  kind: Kind;
}

/** The namespaces that are declared on an element, by prefix */
type Scope = ReadonlyMap<string, string>;

function scopeOf({ attributes }: XmlElement, outer: Scope): Scope {
  const scope = new Map(outer);

  for (const [name, value] of attributes) {
    if (name.startsWith("xmlns:")) {
      scope.set(name.slice(6), value);
    }
  }

  return scope;
}

/** Whether a name in the file is this one, whatever prefix the file uses. */
function isNamed(name: string, scope: Scope, wanted: string): boolean {
  const [prefix, local] = name.split(":");
  const [wantedPrefix, wantedLocal] = wanted.split(":");
  const namespace = wantedPrefix === "rdf" ? RDF : NAMESPACES[wantedPrefix];

  return local === wantedLocal && (scope.get(prefix) ?? NAMESPACES[prefix]) === namespace;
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
  get({ name, kind }: XmpProperty): string[] | undefined {
    for (const { node, scope } of this.descriptions()) {
      for (const [key, value] of node.attributes) {
        if (isNamed(key, scope, name)) {
          return [value];
        }
      }

      const property = elementsIn(node).find(child =>
        isNamed(child.name, scopeOf(child, scope), name),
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
  set({ name, kind }: XmpProperty, values: string[] | undefined): void {
    for (const { node, scope } of this.descriptions()) {
      for (const key of [...node.attributes.keys()]) {
        if (isNamed(key, scope, name)) {
          node.attributes.delete(key);
        }
      }

      node.children = node.children.filter(
        child => typeof child === "string" || !isNamed(child.name, scopeOf(child, scope), name),
      );
    }

    if (values === undefined) {
      return;
    }

    const [prefix] = name.split(":");
    const items = values.map(value =>
      element("rdf:li", kind === "Alt" ? { "xml:lang": "x-default" } : {}, [value]),
    );
    // With its own namespaces, so that it means the same wherever it stands
    const property = element(
      name,
      { [`xmlns:${prefix}`]: NAMESPACES[prefix] },
      kind === "text" ? values : [element(`rdf:${kind}`, { "xmlns:rdf": RDF }, items)],
    );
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
