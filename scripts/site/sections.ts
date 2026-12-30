/** Makes the list that `search.ts` searches, from the pages of the site. */

import { Parser } from "htmlparser2";

import type { Section } from "./search.ts";

/** These can be in the middle of a word. All others are between words */
const IN_WORDS = new Set(["a", "b", "code", "em", "i", "span", "strong"]);

/** The parts of a page, from one heading to the next. The first one has the title of the whole page. */
export function sectionsOf(html: string, page: Pick<Section, "path" | "page">): Section[] {
  const sections: Section[] = [{ ...page, title: "", text: "" }];
  /** The one that is open, such as "h2" */
  let heading: string | undefined;

  const add = (text: string) => {
    sections[sections.length - 1][heading ? "title" : "text"] += text;
  };

  const addSpace = (tag: string) => {
    if (!IN_WORDS.has(tag)) {
      add(" ");
    }
  };

  const parser = new Parser({
    ontext: add,
    onopentag(tag, { id }) {
      addSpace(tag);

      if (tag === "h1") {
        heading = tag;
      } else if (/^h[2-4]$/.test(tag) && id) {
        heading = tag;
        sections.push({ ...page, path: `${page.path}#${id}`, title: "", text: "" });
      }
    },
    onclosetag(tag) {
      if (tag === heading) {
        heading = undefined;
      }

      addSpace(tag);
    },
  });

  parser.end(html);

  return sections.map(({ title, text, ...rest }) => ({
    ...rest,
    title: title.replace(/\s+/g, " ").trim(),
    text: text.replace(/\s+/g, " ").trim(),
  }));
}
