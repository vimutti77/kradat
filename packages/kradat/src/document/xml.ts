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

const encode = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const element = (
  name: string,
  attributes: Record<string, string> = {},
  children: XmlElement["children"] = [],
): XmlElement => ({ name, attributes: new Map(Object.entries(attributes)), children });

/** Comments, instructions such as `<?xpacket?>`, and document types: all are skipped */
const TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;

/** Parse XML. Gives the outermost element, or undefined if there is none. */
export function parseXml(source: string): XmlElement | undefined {
  const top = element("");
  const open = [top];

  for (const [, cdata, closing, opening, attributes, selfClosing, text] of source.matchAll(TOKEN)) {
    const parent = open[open.length - 1];

    if (closing !== undefined) {
      // Ignore an end that has no start
      const at = open.findLastIndex(({ name }) => name === closing);

      if (at > 0) {
        open.length = at;
      }
    } else if (opening !== undefined) {
      const child = element(opening);

      for (const [, name, double, single] of attributes.matchAll(
        /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      )) {
        child.attributes.set(name, decode(double ?? single));
      }

      parent.children.push(child);

      if (!selfClosing) {
        open.push(child);
      }
    } else if (cdata !== undefined) {
      parent.children.push(cdata);
    } else if (text !== undefined) {
      parent.children.push(decode(text));
    }
  }

  return top.children.find(child => typeof child !== "string");
}

export function writeXml({ name, attributes, children }: XmlElement): string {
  const start = [
    name,
    ...[...attributes].map(([key, value]) => `${key}="${encode(value).replaceAll('"', "&quot;")}"`),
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
