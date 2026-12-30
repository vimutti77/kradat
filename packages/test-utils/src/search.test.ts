/** The search of the web site. `bun run test:site` tries it in browsers. */

import { describe, expect, it } from "bun:test";

import { find, type Section, sectionsOf } from "../../../scripts/site/search.ts";

const section = (title: string, text = "", page = "Drawing"): Section => ({
  path: `${title}.html`,
  page,
  title,
  text,
});
const titlesOf = (sections: Section[], query: string) =>
  find(sections, query, 10).map(({ section }) => section.title);
/** With brackets around what was found */
const show = (marked: Array<{ text: string; isFound: boolean }>) =>
  marked.map(({ text, isFound }) => (isFound ? `[${text}]` : text)).join("");

describe("sectionsOf", () => {
  const place = { path: "a.html", page: "Guides › A", title: "A" };

  it("goes from one heading to the next", () => {
    const html =
      '<h1>A</h1>\n<p>One</p><p>two</p>\n<h2 id="b"><a href="#b">B</a></h2><pre>c</pre><h3 id="d">D</h3>';

    expect(sectionsOf(html, place)).toEqual([
      { ...place, text: "One two" },
      { ...place, path: "a.html#b", title: "B", text: "c" },
      { ...place, path: "a.html#d", title: "D", text: "" },
    ]);
  });

  it("keeps words together, and has the signs that people see", () => {
    const html =
      "<p><code>drawText</code>() &amp;lt; &lt;<b>b</b>old&gt; &quot;x&quot;<!-- no --></p>";

    expect(sectionsOf(html, place)[0].text).toBe('drawText() &lt; <bold> "x"');
  });
});

describe("texts of sections", () => {
  it("have no tag that was not there before", () => {
    // In two steps, what is around the first tag became the second one
    const [{ text }] = sectionsOf("<p>1</p> <<b>iframe 2", { path: "", page: "", title: "" });

    expect(text).not.toContain("<iframe");
  });
});

describe("find", () => {
  it("needs all words, wherever they are", () => {
    const sections = [
      section("Tables", "with lines"),
      section("Shapes", "lines"),
      section("Tables", "", "Reading"),
    ];

    expect(find(sections, "table LINES", 10).map(({ section }) => section)).toEqual([sections[0]]);
    expect(find(sections, "reading tables", 10).map(({ section }) => section)).toEqual([
      sections[2],
    ]);
  });

  it("has headings before texts, and whole words before parts of them", () => {
    expect(
      titlesOf(
        [
          section("Fonts", "text"),
          section("Context"),
          section("drawText"),
          section("Textures"),
          section("Text"),
        ],
        "text",
      ),
    ).toEqual(["Text", "drawText", "Textures", "Context", "Fonts"]);
  });

  it("finds functions as people write them", () => {
    const sections = [
      section("drawText(canvas, text, options)"),
      section("drawLine(canvas, line)"),
    ];

    expect(titlesOf(sections, "drawText()")).toEqual(["drawText(canvas, text, options)"]);
  });

  it("takes signs as they are", () => {
    const sections = [section("A", "PDF/A-1 (b) [x] a+b $5"), section("B", "aab")];

    for (const query of ["PDF/A-1", "(b)", "[x]", "a+b", "$5", "/", "\\", "(", "*"]) {
      expect(() => find(sections, query, 10)).not.toThrow();
    }

    expect(titlesOf(sections, "a+b")).toEqual(["A"]);
  });

  it("finds nothing without a word", () => {
    expect(find([section("A")], "  ", 10)).toEqual([]);
  });

  it("shows where the words are", () => {
    const text = `${"before ".repeat(30)}the watermark is here ${"after ".repeat(30)}`.trim();
    const [{ title, excerpt }] = find([section("Watermarks", text)], "watermark", 10);

    expect(show(title)).toBe("[Watermark]s");
    expect(show(excerpt)).toMatch(/^… (before )+the \[watermark\] is here (after )+…$/);
    expect(show(excerpt).length).toBeLessThan(170);
  });

  it("finds not more than somebody wants", () => {
    expect(
      find(
        Array.from({ length: 9 }, () => section("A")),
        "a",
        4,
      ),
    ).toHaveLength(4);
  });
});
