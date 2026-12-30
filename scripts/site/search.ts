/** Finds words in the documentation. `build.ts` makes the list to search, and `page.ts` searches it in the browser. */

export interface Section {
  /** The address on the site, with the heading */
  path: string;
  /** The page that it is in, with its part of the list of pages */
  page: string;
  title: string;
  text: string;
}

/** A text in parts, of which some were searched for */
export type Marked = Array<{ text: string; isFound: boolean }>;

export interface Found {
  section: Section;
  title: Marked;
  /** Where the words are in the text */
  excerpt: Marked;
}

/** How many letters of a text people see, and how many of them are before the word */
const EXCERPT = 150;
const BEFORE = 50;

/** The parts of a page, from one heading to the next. */
export function sectionsOf(html: string, { path, page, title }: Omit<Section, "text">): Section[] {
  const [start, ...parts] = html.split(/(?=<h[2-4] id=")/);

  return [
    // The heading of the whole page is the name of this part already
    { path, page, title, text: textOf(start.replace(/<h1>[^]*?<\/h1>/, "")) },
    ...parts.map(part => {
      const [heading, id] = /^<h\d id="([^"]+)">[^]*?<\/h\d>/.exec(part)!;

      return {
        path: `${path}#${id}`,
        page,
        title: textOf(heading),
        text: textOf(part.slice(heading.length)),
      };
    }),
  ];
}

const IN_WORDS = new Set(["a", "b", "code", "em", "i", "span", "strong"]);

function textOf(html: string): string {
  return (
    html
      // All at once, so that what is left never becomes another tag. Some can be in the middle of a word
      .replace(/<\/?([a-z]*)[^>]*>/g, (_, name: string) => (IN_WORDS.has(name) ? "" : " "))
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&#x27;", "'")
      .replaceAll("&amp;", "&")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** The parts of the pages that have all words of a query, with the best ones first. */
export function find(sections: Section[], query: string, limit: number): Found[] {
  const words = query
    .split(/\s+/)
    // People also search for "drawText()"
    .map(word => word.replace(/^\W+|\W+$/g, "") || word)
    .filter(Boolean)
    .map(word => new RegExp(word.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"), "gi"));

  if (words.length === 0) {
    return [];
  }

  return sections
    .map(section => ({ section, points: pointsOf(section, words) }))
    .filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit)
    .map(({ section }) => ({
      section,
      title: mark(section.title, words),
      excerpt: mark(excerptOf(section.text, words), words),
    }));
}

/** 0 if a word is missing. */
function pointsOf({ title, page, text }: Section, words: RegExp[]): number {
  let sum = 0;

  for (const word of words) {
    const points = Math.max(
      20 * fitOf(title, word),
      5 * fitOf(page, word),
      // A short part says more about its words than a long one
      fitOf(text, word) * (1 + 1 / (1 + text.length / 500)),
    );

    if (points === 0) {
      return 0;
    }

    sum += points;
  }

  return sum;
}

/** 3 for a whole word, 2 for the start of one, such as "Text" in "drawText", and 1 for a part of one. */
function fitOf(text: string, word: RegExp): number {
  let best = 0;

  for (const { 0: found, index } of text.matchAll(word)) {
    const before = text[index - 1] ?? " ";
    const after = text[index + found.length] ?? " ";
    const isStart = !/[\p{L}\p{N}]/u.test(before);
    const isInName = /[\p{Ll}\p{N}]/u.test(before) && /^\p{Lu}/u.test(found);

    if (isStart && !/[\p{L}\p{N}]/u.test(after)) {
      return 3;
    }

    best = Math.max(best, isStart || isInName ? 2 : 1);
  }

  return best;
}

function excerptOf(text: string, words: RegExp[]): string {
  const places = words.map(word => text.search(word)).filter(place => place >= 0);
  const place = places.length > 0 ? Math.min(...places) : 0;

  if (text.length <= EXCERPT) {
    return text;
  }

  // Without parts of words at both ends
  const start = place <= BEFORE ? 0 : text.indexOf(" ", place - BEFORE) + 1;
  const last = text.lastIndexOf(" ", start + EXCERPT);
  const end = start + EXCERPT >= text.length ? text.length : last > place ? last : start + EXCERPT;

  return `${start > 0 ? "… " : ""}${text.slice(start, end)}${end < text.length ? " …" : ""}`;
}

function mark(text: string, words: RegExp[]): Marked {
  const all = new RegExp(words.map(({ source }) => source).join("|"), "gi");
  const parts: Marked = [];
  let end = 0;

  for (const { 0: found, index } of text.matchAll(all)) {
    parts.push({ text: text.slice(end, index), isFound: false }, { text: found, isFound: true });
    end = index + found.length;
  }

  return [...parts, { text: text.slice(end), isFound: false }].filter(({ text }) => text);
}
