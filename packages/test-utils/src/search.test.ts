/** The search of the web site. `bun run test:site` tries it in browsers. */

import { describe, expect, it } from "bun:test";

import { find, type Section } from "../../../scripts/site/search.ts";
import { sectionsOf } from "../../../scripts/site/sections.ts";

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
  const place = { path: "a.html", page: "Guides › A" };
  const textOf = (html: string) => sectionsOf(html, place).map(({ text }) => text);

  it("goes from one heading to the next", () => {
    const html =
      '<h1 id="all"><a href="#all">All of A</a></h1>\n<p>One</p><p>two</p>\n' +
      '<h2 id="b"><a href="#b"><code>b</code>()</a></h2><pre>c</pre><h3 id="d">D</h3>';

    expect(sectionsOf(html, place)).toEqual([
      { ...place, title: "All of A", text: "One two" },
      { ...place, path: "a.html#b", title: "b()", text: "c" },
      { ...place, path: "a.html#d", title: "D", text: "" },
    ]);
  });

  it("keeps words together", () => {
    expect(textOf("<p><code>draw</code>Text() &lt;<b>b</b>old&gt;</p>")).toEqual([
      "drawText() <bold>",
    ]);
  });

  it("has nothing of a tag or a comment", () => {
    expect(textOf('<p>1 <img alt="a > b"> 2</p><!-- c > d --><p>3</p>')).toEqual(["1 2 3"]);
  });

  it("has all signs as people see them", () => {
    expect(textOf("<p>a&nbsp;b &copy; &#8230; &quot; &amp;lt;</p>")).toEqual(['a b © … " &lt;']);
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
