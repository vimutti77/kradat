/** Just enough XML for metadata: elements, attributes and text. Keeps what it does not know. */

export interface XmlElement {
  name: string;
  attributes: Map<string, string>;
  children: Array<XmlElement | string>;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const decode = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, entity: string) => {
    if (!entity.startsWith("#")) {
      return ENTITIES[entity] ?? whole;
    }

    const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : +entity.slice(1);

    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** Signs that XML cannot have, also not as `&#1;` (XML 1.0, 2.2) */
const FORBIDDEN = /[^\t\n\r\x20-\ufffd\u{10000}-\u{10ffff}]/gu;

const encode = (text: string): string =>
  text
    // Word processors use the first of them for a line break
    .replace(/[\v\f]/g, " ")
    .replace(FORBIDDEN, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    // Readers make a line feed of it (2.11)
    .replaceAll("\r", "&#13;");

/** The same between quotes, where readers make a space of all white space (3.3.3). */
const encodeAttribute = (text: string): string =>
  encode(text).replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");

export const element = (
  name: string,
  attributes: Record<string, string> = {},
  children: XmlElement["children"] = [],
): XmlElement => ({ name, attributes: new Map(Object.entries(attributes)), children });

const NAME = /[^\s/>]+/y;
/** One without a value, or without quotes, is skipped */
const ATTRIBUTE = /[\s/=]*([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/y;

/** What is between two signs, and is skipped: comments, instructions such as `<?xpacket?>`, and document types */
const SKIPPED = [
  ["<!--", "-->"],
  ["<?", "?>"],
  ["<!", ">"],
] as const;

/** No metadata has more levels. Each of them takes room while the elements are read */
const MAX_DEPTH = 256;

/**
 * Parse XML. Gives the outermost element, or undefined if there is none.
 *
 * It only goes forward, and what has no end goes to the end of the text, so that no text can take long.
 */
export function parseXml(source: string): XmlElement | undefined {
  const top = element("");
  const open = [top];
  let at = 0;

  /** Go behind the next one of these signs, and give what is before it. */
  const until = (end: string): string => {
    const found = source.indexOf(end, at);
    const text = source.slice(at, found < 0 ? undefined : found);

    at = found < 0 ? source.length : found + end.length;

    return text;
  };

  while (at < source.length) {
    const parent = open[open.length - 1];
    const skipped = SKIPPED.find(([start]) => source.startsWith(start, at));

    if (source.startsWith("<![CDATA[", at)) {
      at += 9;
      parent.children.push(until("]]>"));
    } else if (skipped) {
      at += skipped[0].length;
      until(skipped[1]);
    } else if (source.startsWith("</", at)) {
      const name = until(">").slice(2).trim();
      // Ignore an end that has no start
      const index = open.findLastIndex(({ name: other }) => name === other);

      if (index > 0) {
        open.length = index;
      }
    } else if (source[at] === "<") {
      const child = readTag();

      if (!child) {
        // Somebody has forgotten to write "&lt;"
        parent.children.push("<");
      } else {
        parent.children.push(child);

        if (!until(">").endsWith("/")) {
          open.push(child);
        }
      }

      if (open.length > MAX_DEPTH) {
        return undefined;
      }
    } else {
      const next = source.indexOf("<", at);
      const end = next < 0 ? source.length : next;

      parent.children.push(decode(source.slice(at, end)));
      at = end;
    }
  }

  return top.children.find(child => typeof child !== "string");

  /** Go behind the attributes of an element. Undefined if there is none here, and then behind the sign. */
  function readTag(): XmlElement | undefined {
    NAME.lastIndex = ++at;

    const [name] = NAME.exec(source) ?? [];

    if (name === undefined) {
      return undefined;
    }

    const found = element(name);

    at += name.length;
    ATTRIBUTE.lastIndex = at;

    for (let match = ATTRIBUTE.exec(source); match; match = ATTRIBUTE.exec(source)) {
      const [, key, double, single] = match;
      const value = double ?? single;

      at = ATTRIBUTE.lastIndex;

      if (value !== undefined) {
        found.attributes.set(key, decode(value));
      }
    }

    return found;
  }
}

export function writeXml({ name, attributes, children }: XmlElement): string {
  const start = [
    name,
    ...[...attributes].map(([key, value]) => `${key}="${encodeAttribute(value)}"`),
  ];
  const content = children
    .map(child => (typeof child === "string" ? encode(child) : writeXml(child)))
    .join("");

  return content === "" ? `<${start.join(" ")}/>` : `<${start.join(" ")}>${content}</${name}>`;
}

/** All text inside of an element. */
export const textOf = ({ children }: XmlElement): string =>
  children.map(child => (typeof child === "string" ? child : textOf(child))).join("");

export const elementsIn = ({ children }: XmlElement): XmlElement[] =>
  children.filter(child => typeof child !== "string");
