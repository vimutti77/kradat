import { describe, expect, it } from "bun:test";

import { parseDeclarations, splitAt, StyleSheet } from "./css";
import { allElements, parseXml } from "./xml";

const DRAWING = parseXml(`<svg>
  <g id="first" class="big red"><rect data-a="one two"/><circle/><path class="red"/></g>
  <g lang="en-US"><g><path id="last"/></g></g>
</svg>`)!;

/** The names or ids of the elements that a selector is for */
function chosen(selector: string): string[] {
  const sheet = new StyleSheet();

  sheet.add(`${selector} { fill: red }`);

  return [...allElements(DRAWING)]
    .filter(element => sheet.declarationsFor(element).length > 0)
    .map(({ name, attributes }) => attributes.get("id") ?? name);
}

/** The value that counts for the last path */
function valueOf(css: string): string | undefined {
  const sheet = new StyleSheet();
  const last = [...allElements(DRAWING)].at(-1)!;

  sheet.add(css);

  return sheet.declarationsFor(last).at(-1)?.value;
}

describe("Style sheets", () => {
  it("say which elements they are for", () => {
    expect(chosen("path")).toEqual(["path", "last"]);
    expect(chosen("*")).toHaveLength(8);
    expect(chosen("#first")).toEqual(["first"]);
    expect(chosen(".red")).toEqual(["first", "path"]);
    expect(chosen("path.red")).toEqual(["path"]);
    expect(chosen(".red.big")).toEqual(["first"]);
    expect(chosen("rect, circle")).toEqual(["rect", "circle"]);
    expect(chosen("[class]")).toEqual(["first", "path"]);
    expect(chosen("[class=red]")).toEqual(["path"]);
    expect(chosen('[class="big red"]')).toEqual(["first"]);
    expect(chosen("[data-a~='two']")).toEqual(["rect"]);
    expect(chosen("[lang|=en]")).toEqual(["g"]);
    expect(chosen("[data-a^=one]")).toEqual(["rect"]);
    expect(chosen("[data-a$=two]")).toEqual(["rect"]);
    expect(chosen("[data-a*='e t']")).toEqual(["rect"]);
    expect(chosen("[data-a*='']")).toEqual([]);
    // What is in the brackets was read again and again
    expect(chosen("path:not(.red)")).toEqual(["last"]);
    expect(chosen("path:not(.red):not(.big), circle:not(.red)")).toEqual(["circle", "last"]);
    expect(chosen(":root")).toEqual(["svg"]);
  });

  it("say where these elements are", () => {
    expect(chosen("g path")).toEqual(["path", "last"]);
    expect(chosen("svg > g > path")).toEqual(["path"]);
    expect(chosen("svg>g g path")).toEqual(["last"]);
    expect(chosen("rect + circle")).toEqual(["circle"]);
    expect(chosen("rect + path")).toEqual([]);
    expect(chosen("rect ~ *")).toEqual(["circle", "path"]);
    expect(chosen("#first > :first-child")).toEqual(["rect"]);
    expect(chosen("#first > :last-child")).toEqual(["path"]);
    expect(chosen("path:only-child")).toEqual(["last"]);
    expect(chosen("#first > :nth-child(2)")).toEqual(["circle"]);
    expect(chosen("#first > :nth-child(odd)")).toEqual(["rect", "path"]);
    expect(chosen("#first > :nth-child(even)")).toEqual(["circle"]);
    expect(chosen("#first > :nth-child(-n + 2)")).toEqual(["rect", "circle"]);
  });

  it("can be about what paper does not have", () => {
    expect(chosen("path:hover")).toEqual([]);
    expect(chosen("path::before")).toEqual([]);
    expect(chosen("path:nth-child(x)")).toEqual([]);
    // The other one still counts
    expect(chosen("path:hover, rect")).toEqual(["rect"]);
  });

  it("have rules that count more than others", () => {
    expect(valueOf("path { fill: a } path { fill: b }")).toBe("b");
    expect(valueOf("#last { fill: a } g g path { fill: b }")).toBe("a");
    expect(valueOf("path:not(.red) { fill: a } g path { fill: b } * { fill: c }")).toBe("a");
    expect(valueOf("path, #last { fill: a } path:only-child { fill: b }")).toBe("a");
    // Those for a type are kept apart from those for all types, but the last one still counts
    expect(valueOf("g :only-child { fill: a } path:only-child { fill: b }")).toBe("b");
    expect(valueOf("path:only-child { fill: a } g :only-child { fill: b }")).toBe("b");
  });

  it("are only compared with the elements that they can be for", () => {
    const sheet = new StyleSheet();
    const classes = Array.from({ length: 2000 }, (_, i) => `cls-${i}`);
    const paths = classes.map(name => `<path class="${name}"/>`).join("");

    // Programs write one for each look. With 10 000 elements, that took seconds
    sheet.add(classes.map(name => `.${name} { fill: red }`).join(" "));

    const all = [...allElements(parseXml(`<svg>${paths.repeat(15)}</svg>`)!)];

    expect(all.flatMap(element => sheet.declarationsFor(element))).toHaveLength(30_000);
  });

  it("are read without what is not for us", () => {
    expect(
      valueOf(`<!-- @import url("a;b.css"); @charset "utf-8";
        /* path { fill: a } */ @media print { path { fill: b } } @media (min-width: 9px) { path { fill: c } }
        @font-face { font-family: x; src: url(x) } -->`),
    ).toBe("b");
    expect(valueOf("path { fill: a")).toBe("a");
  });

  it("are the ones for print", () => {
    const isUsed = (media: string): boolean =>
      valueOf(`@media ${media} { path { fill: a } }`) === "a";

    for (const media of [
      ...["print", "all", "only print", "PRINT", "screen, print", "not screen"],
      ...["(prefers-color-scheme: light)", "not (prefers-color-scheme:dark)"],
      // Those were not known, or did not count
      ...["(prefers-reduced-motion: no-preference)", "print and (not (prefers-contrast: more))"],
      ...["(prefers-color-scheme: dark) or (prefers-color-scheme: light)", "not speech"],
      ...["((prefers-color-scheme: light) and (not (prefers-reduced-motion)))", "print, tv"],
    ]) {
      expect([media, isUsed(media)]).toEqual([media, true]);
    }

    for (const media of [
      ...["screen", "only screen", "not print", "not all", "screen and (min-width: 9px)"],
      ...["(prefers-color-scheme: dark)", "print and (prefers-color-scheme: dark)", "tv"],
      ...["(prefers-reduced-motion: reduce)", "print and (min-width: 9px)"],
      ...["print or screen", "print and", "not", "((prefers-color-scheme: light)", "print print"],
      ...["(prefers-color-scheme: light) and print or print", "(prefers-contrast: more)"],
    ]) {
      expect([media, isUsed(media)]).toEqual([media, false]);
    }
  });

  // The words between them were looked for from each space on
  it("can have many spaces in their conditions", () => {
    const media = `print${" ".repeat(300_000)}x`;

    expect(valueOf(`@media ${media} { path { fill: a } } path { fill: b }`)).toBe("b");
  });

  it("are read without what is damaged", () => {
    expect(valueOf("path { x: '}\"'; y: \"'}\"; fill: a }")).toBe("a");
    // Quotes without an end do not take the rest of the file
    expect(valueOf("g { x: 'a }\n} path { fill: a }")).toBe("a");
    expect(valueOf("} path { fill: a }")).toBeUndefined();
    expect(valueOf("path")).toBeUndefined();
  });

  it("cannot have too many rules for too many elements", () => {
    const sheet = new StyleSheet();
    const all = [...allElements(parseXml(`<svg>${"<g/>".repeat(20_000)}</svg>`)!)];

    // Elements were copied for each of these, which took minutes
    sheet.add("* ~ * { fill: red } ".repeat(20));
    expect(all.map(element => sheet.declarationsFor(element)).at(-1)).toHaveLength(20);
    // This one goes through all others for each of them
    sheet.add("* ~ x ~ * { fill: red }");
    expect(() => all.map(element => sheet.declarationsFor(element))).toThrow("too many rules");
  });
});

describe("Declarations", () => {
  it("have a name and a value", () => {
    expect(
      parseDeclarations("FILL: Red;; stroke : a b ! important; /* x: y; */ --My-color:#fff; x"),
    ).toEqual([
      { name: "fill", value: "Red", isImportant: false },
      { name: "stroke", value: "a b", isImportant: true },
      { name: "--My-color", value: "#fff", isImportant: false },
    ]);
  });

  it("can have a semicolon in quotes and in brackets", () => {
    expect(splitAt("a: url(data:;x); b: ';)'; c", ";")).toEqual([
      "a: url(data:;x)",
      "b: ';)'",
      "c",
    ]);
  });
});
