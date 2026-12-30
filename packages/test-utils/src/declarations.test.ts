/** Checks how `bun run site` reads the types of the packages, for the reference on the web site. */

import { describe, expect, it } from "bun:test";

import {
  alternativesOf,
  type Declaration,
  readDeclarations,
  split,
  Types,
} from "../../../scripts/site/declarations.ts";

/** As `bun build --dts` prints it */
const source = `import type { Color } from "./color.js";
/** How large something is, such as "a; b" or { c }. */
export type Size = SizeName | {
    width: number;
};
declare const SIZES: {
    readonly a4: readonly [595.28, 841.89];
    readonly "a4-wide": readonly [841.89, 595.28];
};
export type SizeName = keyof typeof SIZES;
export type Side = "left" | "right";
/** What went wrong. */
export type Code =
/** It is broken */
"broken"
/** Nobody knows */
 | "unknown";
export interface Point {
    /** To the right */
    x: number;
    y: number;
}
export interface Options extends Partial<Point>, Omit<Look, "alt"> {
    /**
     * Where it is.
     * Defaults to \`left\`
     */
    side?: Side;
    /** Its own comment */
    y?: number;
}
export interface Look {
    color?: Color;
    alt?: string;
    linear?: never;
}
/** A page. */
export declare class Page extends Base implements Iterable<Point> {
    private readonly secret;
    /** Its number */
    readonly number: number;
    private constructor();
    /** What it says. */
    get text(): string;
    set text(value: string | undefined);
    [Symbol.iterator](): Iterator<Point>;
    /**
     * Draw something.
     *
     * @param what Its name,
     * or more
     * @returns Where it is
     */
    draw(what: string, { side, ...more }?: Options): Point;
    /** @internal */
    helper(): void;
    protected target(): void;
    static open(done: (page: Page) => void): Page;
}
export declare const double: (value: number) => number;
export declare function mix([red, green]: readonly number[], part: number): number[];
export declare function group<T extends Page, U>(on: T, more: U, draw: (on: T) => void): void;
export interface Changes<T extends Side = Side> {
    value?: ValueFor<T>;
    comb?: OnlyFor<"left" | "right", T, boolean | null>;
    size?: number | undefined;
    linear?: undefined;
}
export declare class Kind<T extends Side = Side> {
    get side(): T;
    get other(): Kind<Exclude<Side, "left">> | undefined;
}
export declare class Left extends Kind<"left"> {
}
export declare function change<T extends Side>(field: Extract<Fields, {
    type: T;
}>, changes: Changes<T>): Promise<T>;
export {};
`;

const declarations = readDeclarations(source);
const types = new Types(declarations);
const get = (name: string): Declaration => types.get(name)!;
const namesOf = (type: string): string[] | undefined =>
  types.membersOf(type)?.map(({ name, isOptional }) => `${name}${isOptional ? "?" : ""}`);

describe("types for the reference", () => {
  it("divides code only outside of brackets, texts and comments", () => {
    expect(split('a, (b, c) => d<e, f>, "g, h", /** i, j */ k', ",")).toEqual([
      "a",
      "(b, c) => d<e, f>",
      '"g, h"',
      "/** i, j */ k",
    ]);
  });

  it("finds everything, with its comment", () => {
    expect(declarations.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "type Size",
      "const SIZES",
      "type SizeName",
      "type Side",
      "type Code",
      "interface Point",
      "interface Options",
      "interface Look",
      "class Page",
      "function double",
      "function mix",
      "function group",
      "interface Changes",
      "class Kind",
      "class Left",
      "function change",
    ]);
    expect(get("Size").comment.text).toBe('How large something is, such as "a; b" or { c }.');
    // The comment of the one before it is not its own
    expect(get("SizeName").comment.text).toBe("");
  });

  it("leaves out what is not public", () => {
    expect(get("Page").members.map(({ name }) => name)).toEqual([
      "number",
      "text",
      "[Symbol.iterator]",
      "draw",
      "open",
    ]);
  });

  it("knows what can be set, and to what", () => {
    const [number, text] = get("Page").members;

    expect(number.canChange).toBe(false);
    expect([text.type, text.canChange]).toEqual(["string", true]);
  });

  it("reads parameters, also those that are taken apart", () => {
    const draw = get("Page").members.find(({ name }) => name === "draw")!;

    expect(draw.comment.text).toBe("Draw something.");
    expect(draw.comment.params.get("what")).toBe("Its name,\nor more");
    expect(draw.comment.returns).toBe("Where it is");
    expect(draw.signature!.returns).toBe("Point");
    expect(
      draw.signature!.parameters.map(({ name, type, isOptional }) => [name, type, isOptional]),
    ).toEqual([
      ["what", "string", false],
      ["options", "Options", true],
    ]);
    expect(get("double").signature!.returns).toBe("number");
  });

  // `drawGroup()` had no parameters on the web site
  it("reads what a type parameter stands for", () => {
    expect(get("group").signature!.parameters.map(({ name, type }) => [name, type])).toEqual([
      ["on", "Page"],
      ["more", "unknown"],
      ["draw", "(on: Page) => void"],
    ]);
  });

  // The names of `FieldChanges<T>` were not on the web site, and `Extract<…>` tells readers nothing
  it("shows types that depend on what is given as people can give them", () => {
    const { parameters, returns } = get("change").signature!;

    expect([...parameters.map(({ type }) => type), returns]).toEqual([
      "Fields",
      "Changes",
      "Promise<Side>",
    ]);
    expect(types.membersOf("Changes")!.map(({ name, type }) => [name, type])).toEqual([
      ["value", "string | boolean | readonly string[] | null"],
      ["comb", "boolean | null"],
      ["size", "number"],
    ]);
  });

  // `annotation.type` was a `T`, and `PdfLink` extended nothing that the web site knows
  it("shows what the type of a class can be", () => {
    expect(get("Kind").members.map(({ type }) => type)).toEqual([
      "Side",
      'Kind<Exclude<Side, "left">> | undefined',
    ]);
    expect([get("Kind").parents, get("Left").parents]).toEqual([[], ["Kind"]]);
  });

  it("reads parameters that are lists, and are taken apart", () => {
    const mix = readDeclarations(source).find(({ name }) => name === "mix")!;

    expect(mix.signature!.parameters.map(({ name, type }) => [name, type])).toEqual([
      ["values", "readonly number[]"],
      ["part", "number"],
    ]);
  });

  it("puts together what an object has", () => {
    expect(namesOf("Options")).toEqual(["side?", "y?", "x?", "color?"]);
    // `linear` cannot be given. It only tells TypeScript that this is not another type
    expect(namesOf("Point & Look")).toEqual(["x", "y", "color?", "alt?"]);
    expect(namesOf('Pick<Look, "alt">')).toEqual(["alt?"]);
    expect(namesOf("Required<Look>")).toEqual(["color", "alt"]);
    expect(namesOf("Page")).toBeUndefined();
    expect(namesOf("Size")).toBeUndefined();
    expect(types.membersOf("Options")![1].comment.text).toBe("Its own comment");
  });

  it("knows the values of a type", () => {
    expect(types.valuesOf("Side")).toEqual(['"left"', '"right"']);
    expect(types.valuesOf("SizeName")).toEqual(['"a4"', '"a4-wide"']);
    expect(types.valuesOf("Size")).toBeUndefined();
  });

  it("gives each value the comment in front of it", () => {
    expect(
      alternativesOf(get("Code").type).map(({ type, comment }) => [type, comment.text]),
    ).toEqual([
      ['"broken"', "It is broken"],
      ['"unknown"', "Nobody knows"],
    ]);
  });

  // Fonts and streams both have a "Filter", and the reference showed that of the fonts for a stream
  it("notices names that mean something else in each file", () => {
    const others = readDeclarations("interface Filter {\n    a: string;\n}\n");
    const known = new Types(declarations, [...declarations, ...others, ...others]);

    expect([...known.ambiguous]).toEqual(["Filter"]);
  });
});
