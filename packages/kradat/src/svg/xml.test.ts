import { describe, expect, it } from "bun:test";

import { allElements, elementsIn, parseXml, textOf, type XmlElement } from "./xml";

function parse(text: string): XmlElement {
  const root = parseXml(text);

  if (!root) {
    throw new Error("There is nothing in it");
  }

  return root;
}

const namesIn = (text: string): string[] => [...allElements(parse(text))].map(({ name }) => name);

describe("XML", () => {
  it("has elements with attributes and texts", () => {
    const root = parse(`<?xml version="1.0"?><!-- <a> --><svg a="1 > 0" b='"' c = "3"
      d=4><g><!-- --><rect/></g>one<g>two<![CDATA[<three>]]></g></svg><after/>`);

    expect([...root.attributes]).toEqual([
      ["a", "1 > 0"],
      ["b", '"'],
      ["c", "3"],
      ["d", "4"],
    ]);
    expect([...allElements(root)].map(({ name }) => name)).toEqual(["svg", "g", "rect", "g"]);
    expect(textOf(root)).toBe("onetwo<three>");
    expect(elementsIn(root)[1].parent).toBe(root);
  });

  it("has other signs for some letters", () => {
    expect(textOf(parse("<a>&lt;&amp;&gt;&quot;&apos; &#65;&#x42;&nbsp;</a>"))).toBe(
      "<&>\"' AB\u00a0",
    );
    expect(parse('<a b="&lt;1&#50;"/>').attributes.get("b")).toBe("<12");
    // These stand for nothing
    expect(textOf(parse("<a>R&D &what; &#0;&#x110000;&;</a>"))).toBe("R&D &what; &;");
  });

  it("can have names for texts", () => {
    const root = parse(`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "svg11.dtd" [
      <!ENTITY ns "http://www.w3.org/2000/svg"> <!ENTITY both 'a&ns;'>
    ]><svg xmlns="&ns;">&both;</svg>`);

    expect(root.attributes.get("xmlns")).toBe("http://www.w3.org/2000/svg");
    expect(textOf(root)).toBe("ahttp://www.w3.org/2000/svg");
    expect(namesIn('<!DOCTYPE svg SYSTEM "[a]"><svg/>')).toEqual(["svg"]);
    expect(namesIn('<!DOCTYPE svg><svg a="[1]"><g/></svg>')).toEqual(["svg", "g"]);
  });

  it("can have a prefix for SVG", () => {
    expect(
      namesIn('<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:g><s:rect/></s:g><s:a/></s:svg>'),
    ).toEqual(["svg", "g", "rect", "a"]);
  });

  it("can have elements of other languages, which are not drawn", () => {
    expect(
      namesIn(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="other"><x:rect/>
        <a xmlns="other"><rect/><svg xmlns="http://www.w3.org/2000/svg"><g/></svg></a><g/></svg>`),
    ).toEqual(["svg", "x:rect", ":a", ":rect", "svg", "g", "g"]);
    // Browsers do not show such a file, but all other programs do
    expect(namesIn('<svg xmlns="wrong"><rect/></svg>')).toEqual(["svg", "rect"]);
  });

  it("is read as far as possible if there are mistakes", () => {
    expect(namesIn("<svg><g><rect></g><a/>")).toEqual(["svg", "g", "rect", "a"]);
    expect(elementsIn(parse("<svg><g><rect></g><a/>")).map(({ name }) => name)).toEqual(["g", "a"]);
    expect(namesIn("<svg></b><g/></svg>")).toEqual(["svg", "g"]);
    expect(textOf(parse("<a>1 < 2 <3</a>"))).toBe("1 < 2 <3");
    expect(parse('<a b="1" b="2" c d="').attributes.get("b")).toBe("1");
    expect(namesIn("<svg><g")).toEqual(["svg", "g"]);
    expect(parseXml("")).toBeUndefined();
    expect(parseXml("Hello")).toBeUndefined();
  });

  it("cannot be deeper or longer than any picture is", () => {
    expect(() => parse("<g>".repeat(300))).toThrow("levels");

    // Each stands for ten of the one before, so all together for 10 billion letters
    const names = Array.from(
      { length: 10 },
      (_, i) => `<!ENTITY e${i} "${i ? `&e${i - 1};`.repeat(10) : "0123456789"}">`,
    );

    expect(() => parse(`<!DOCTYPE svg [${names.join("")}]><svg>&e9;</svg>`)).toThrow("too much");
  });
});
