/** Reads XML (https://www.w3.org/TR/xml/). Mistakes in it do not stop it, because browsers show many such files too. */

import { PdfError } from "../syntax/errors";

export interface XmlElement {
  /** Without the prefix, if that stands for SVG. Those of other languages have one */
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: XmlNode[];
  readonly parent: XmlElement | undefined;
}

export type XmlNode = XmlElement | string;

export const isElement = (node: XmlNode): node is XmlElement => typeof node !== "string";

export const elementsIn = (element: XmlElement): XmlElement[] => element.children.filter(isElement);

/** All elements in this one, and itself, in the order of the file. */
export function* allElements(root: XmlElement): Generator<XmlElement> {
  const waiting = [root];

  for (let element = waiting.pop(); element; element = waiting.pop()) {
    yield element;

    for (let i = element.children.length - 1; i >= 0; i--) {
      const child = element.children[i];

      if (isElement(child)) {
        waiting.push(child);
      }
    }
  }
}

/** The text in an element, with that of the elements in it. */
export function textOf(element: XmlElement): string {
  return element.children.map(node => (isElement(node) ? textOf(node) : node)).join("");
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** More than any picture has. Each level takes room while drawing */
const MAX_DEPTH = 256;

/** What entities can add to a file. Without that, a few lines can stand for gigabytes of text */
const MAX_ENTITY_TEXT = 10_000_000;

const ATTRIBUTE = /[\s/]*([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;

/**
 * Read a file, and give its first element. Undefined if there is none.
 *
 * @param onCut Called if the file ends before this element does
 */
export const parseXml = (text: string, onCut?: () => void): XmlElement | undefined =>
  new XmlParser(text).parse(onCut);

class XmlParser {
  private pos = 0;
  private root: XmlElement | undefined;
  /** The elements that have not ended yet, from the outside to the inside */
  private readonly open: XmlElement[] = [];
  /** What the names without a prefix belong to, for each of these */
  private readonly languages: string[] = [];
  private readonly entities = new Map(
    Object.entries({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" }),
  );
  private entityText = 0;
  /** Prefixes that stand for SVG, as in `<svg:path>` */
  private readonly prefixes = new Set<string>();

  constructor(private readonly text: string) {}

  parse(onCut?: () => void): XmlElement | undefined {
    const { text } = this;

    while (this.pos < text.length) {
      const start = text.indexOf("<", this.pos);

      this.addText(this.decode(text.slice(this.pos, start < 0 ? text.length : start)));

      if (start < 0) {
        break;
      }

      this.pos = start;
      this.readTag();

      if (this.root && this.open.length === 0) {
        break;
      }
    }

    if (this.open.length > 0) {
      onCut?.();
    }

    return this.root;
  }

  private addText(text: string): void {
    if (text) {
      this.open.at(-1)?.children.push(text);
    }
  }

  /** Go behind the next one of these signs, and give what is before it. */
  private until(end: string): string {
    const at = this.text.indexOf(end, this.pos);
    const found = this.text.slice(this.pos, at < 0 ? undefined : at);

    this.pos = at < 0 ? this.text.length : at + end.length;

    return found;
  }

  private skip(start: string): boolean {
    const isThere = this.text.startsWith(start, this.pos);

    this.pos += isThere ? start.length : 0;

    return isThere;
  }

  private readTag(): void {
    if (this.skip("<!--")) {
      this.until("-->");
    } else if (this.skip("<![CDATA[")) {
      this.addText(this.until("]]>"));
    } else if (this.skip("<?")) {
      this.until("?>");
    } else if (this.skip("<!")) {
      this.readDoctype();
    } else if (this.skip("</")) {
      this.close(this.until(">").trim());
    } else if (/[\p{L}_:]/u.test(this.text[this.pos + 1] ?? "")) {
      this.pos++;
      this.readElement();
    } else {
      // Not a tag, but someone has forgotten to write "&lt;"
      this.pos++;
      this.addText("<");
    }
  }

  /** Files of Illustrator name their addresses there. */
  private readDoctype(): void {
    const start = this.pos;
    const inside = this.until("[");

    if (inside.includes(">") || this.pos === this.text.length) {
      this.pos = start;
      this.until(">");

      return;
    }

    for (const [, name, first, second] of this.until("]").matchAll(
      /<!ENTITY\s+([^\s%]+)\s+(?:"([^"]*)"|'([^']*)')\s*>/g,
    )) {
      this.entities.set(name, this.decode(first ?? second));
    }

    this.until(">");
  }

  private decode(text: string): string {
    return text.includes("&")
      ? text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([^\s&;]+));/gi, (all, hex, decimal, name) => {
          if (name !== undefined) {
            const value = this.entities.get(name);

            this.entityText += value?.length ?? 0;

            if (this.entityText > MAX_ENTITY_TEXT) {
              throw new PdfError("too-large", "The entities of the SVG file contain too much text");
            }

            return value ?? all;
          }

          const code = hex === undefined ? Number(decimal) : parseInt(hex, 16);

          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
        })
      : text;
  }

  private withoutPrefix(name: string): string {
    const [prefix, local] = name.split(":", 2);

    return local !== undefined && this.prefixes.has(prefix) ? local : name;
  }

  private readElement(): void {
    const { text } = this;
    const [name] = /[^\s/>]*/y.exec(text.slice(this.pos, this.pos + 200)) ?? [""];
    const attributes = new Map<string, string>();

    this.pos += name.length;
    ATTRIBUTE.lastIndex = this.pos;

    for (let match = ATTRIBUTE.exec(text); match; match = ATTRIBUTE.exec(text)) {
      const [, key, double, single, plain] = match;
      const value = this.decode(double ?? single ?? plain ?? "");

      this.pos = ATTRIBUTE.lastIndex;

      // The first one counts
      if (!attributes.has(key)) {
        attributes.set(key, value);
      }

      if (key.startsWith("xmlns:") && value === SVG_NAMESPACE) {
        this.prefixes.add(key.slice(6));
      }
    }

    const isEmpty = this.until(">").trimEnd().endsWith("/");
    const parent = this.open.at(-1);
    const local = this.withoutPrefix(name);
    const language = attributes.get("xmlns") ?? this.languages.at(-1) ?? SVG_NAMESPACE;
    // The first one can have a wrong address, or none
    const isForeign = parent !== undefined && language !== SVG_NAMESPACE && !name.includes(":");
    const element = { name: isForeign ? `:${local}` : local, attributes, children: [], parent };

    this.root ??= element;
    parent?.children.push(element);

    if (!isEmpty) {
      if (this.open.length === MAX_DEPTH) {
        throw new PdfError("too-large", `The SVG file has more than ${MAX_DEPTH} levels`);
      }

      this.open.push(element);
      this.languages.push(parent ? language : SVG_NAMESPACE);
    }
  }

  /** End an element, and those in it that were forgotten. */
  private close(name: string): void {
    const local = this.withoutPrefix(name);
    const index = this.open.findLastIndex(
      element => element.name === local || element.name === `:${local}`,
    );

    if (index >= 0) {
      this.open.length = index;
      this.languages.length = index;
    }
  }
}
