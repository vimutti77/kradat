import { describe, expect, it } from "bun:test";

import { StyleSheet } from "./css";
import { type Style, Styles } from "./style";
import { allElements, parseXml } from "./xml";

/** The style of the last element */
function styleOf(inside: string, css = ""): Style {
  const sheet = new StyleSheet();

  sheet.add(css);

  return new Styles(sheet).inFile([...allElements(parseXml(`<svg>${inside}</svg>`)!)].at(-1)!);
}

const get = (name: string, inside: string, css?: string): string | undefined =>
  styleOf(inside, css).get(name);

describe("Styles", () => {
  it("come from attributes, style sheets, and then the element itself", () => {
    expect(get("fill", '<a fill="red"/>')).toBe("red");
    expect(get("fill", '<a fill="red"/>', "a { fill: blue }")).toBe("blue");
    expect(get("fill", '<a fill="red" style="fill: green"/>', "a { fill: blue }")).toBe("green");
    expect(get("fill", '<a style="fill: green"/>', "a { fill: blue !important }")).toBe("blue");
  });

  it("come from the elements around, if they are inherited", () => {
    const inside = '<g fill="red" opacity=".5"><a/></g>';

    expect(get("fill", inside)).toBe("red");
    expect(get("opacity", inside)).toBeUndefined();
    expect(get("opacity", '<g opacity=".5"><a opacity="inherit"/></g>')).toBe(".5");
    expect(get("fill", '<g fill="red"><a fill="unset"/></g>')).toBe("red");
    expect(get("fill", '<g fill="red"><a fill="initial"/></g>')).toBeUndefined();
    expect(get("opacity", '<g opacity=".5"><a opacity="unset"/></g>')).toBeUndefined();
    expect(
      styleOf('<g text-decoration="a"><a text-decoration="b"/></g>').all("text-decoration"),
    ).toEqual(["a", "b"]);
  });

  it("are not from attributes that are none", () => {
    // This one is only for style sheets
    expect(get("font-kerning", '<a font-kerning="none"/>')).toBeUndefined();
    expect(get("font-kerning", '<g style="font-kerning: none"><a/></g>')).toBe("none");
  });

  it("are as if they were not there if they are wrong", () => {
    expect(get("fill", '<g fill="red"><a fill="bluish"/></g>')).toBe("red");
    expect(get("fill", '<a fill="red" style="fill: rgb(1)"/>')).toBe("red");
    expect(get("fill", '<a fill="url(#a) red"/>')).toBe("url(#a) red");
    expect(get("fill", '<a fill="Context-Fill"/>')).toBe("Context-Fill");
  });

  it("have a color that others can use", () => {
    expect(get("color", '<g color="red"><a color="currentColor"/></g>')).toBe("red");
  });

  it("can have variables", () => {
    const css = ":root { --main: red; --Main: blue; --both: var(--main) var(--Main) }";

    expect(get("fill", '<a style="fill: var(--main)"/>', css)).toBe("red");
    expect(get("fill", '<a style="fill: var( --Main , green)"/>', css)).toBe("blue");
    expect(get("x", '<a style="x: var(--both)"/>', css)).toBe("red blue");
    expect(get("fill", '<a style="fill: var(--no, rgb(1, 2, 3))"/>', css)).toBe("rgb(1, 2, 3)");
    expect(get("fill", '<a style="fill: var(--no, var(--main))"/>', css)).toBe("red");
    expect(get("fill", '<g fill="red"><a style="fill: var(--no)"/></g>')).toBe("red");
  });

  it("can have variables in circles, and names without an end", () => {
    expect(get("x", '<a style="--a: var(--a); x: var(--a)"/>')).toBeUndefined();
    // Twice as long each time
    expect(get("x", '<a style="--a: var(--a) var(--a); x: var(--a)"/>')).toBeUndefined();

    const start = performance.now();

    get("x", `<a style="x: ${"var(".repeat(2000)}"/>`);
    get("x", `<a style="x: var(--${"a".repeat(9000)}"/>`);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("have a size for fonts", () => {
    const sizeOf = (inside: string): number => Math.round(styleOf(inside).fontSize * 10) / 10;

    expect(sizeOf("<a/>")).toBe(16);
    expect(sizeOf('<a font-size="20"/>')).toBe(20);
    expect(sizeOf('<g font-size="20"><a font-size="1.5em"/></g>')).toBe(30);
    expect(sizeOf('<g font-size="20"><a font-size="50%"/></g>')).toBe(10);
    expect(sizeOf('<g font-size="20"><a font-size="2rem"/></g>')).toBe(32);
    expect(sizeOf('<g font-size="12"><a font-size="larger"/></g>')).toBe(14.4);
    expect(sizeOf('<g font-size="12"><a font-size="initial"/></g>')).toBe(16);
    expect(sizeOf('<g font-size="12"><a font-size="-5"/></g>')).toBe(12);
    expect(sizeOf('<a font-size="x-large"/>')).toBe(24);
  });

  it("can be several at once", () => {
    const font = styleOf("<a style=\"font: italic bold 12px/1.5 'Open Sans', serif\"/>");

    expect(
      ["font-style", "font-weight", "font-size", "font-family"].map(name => font.get(name)),
    ).toEqual(["italic", "bold", "12px", "'Open Sans', serif"]);
    expect(get("font-weight", '<g font-weight="bold"><a style="font: 12px serif"/></g>')).toBe(
      "normal",
    );
    expect(get("font-size", '<a style="font: serif"/>')).toBeUndefined();
    expect(get("marker-mid", '<a style="marker: url(#a)"/>')).toBe("url(#a)");
  });

  it("have some words, in any case", () => {
    const style = styleOf('<a style="display: NONE"/>');

    expect(style.choice("display", "block", "none")).toBe("none");
    expect(style.choice("display", "block")).toBeUndefined();
  });
});
