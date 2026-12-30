/** Runs an example, in a thread of its own. So the page goes on, and can stop it at any time. */

import type { Answer, Order } from "./messages.ts";
import { withImports } from "./program.ts";

const tell = (answer: Answer): void => self.postMessage(answer);

for (const level of ["log", "warn", "error"] as const) {
  const write = console[level].bind(console);

  console[level] = (...values: unknown[]) => {
    write(...values);
    tell({
      type: "log",
      level,
      text: values.map(value => (typeof value === "string" ? value : inspect(value))).join(" "),
    });
  };
}

/** A value as consoles show it: only what is near the top, because pages lead to the whole document. */
function inspect(value: unknown, depth = 0): string {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value === "function") {
    return `[Function ${value.name}]`;
  }

  if (typeof value !== "object" || value === null || value instanceof Error) {
    return String(value);
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  const isList = Array.isArray(value);
  const name = isList ? "" : (value.constructor?.name ?? "");

  if (ArrayBuffer.isView(value)) {
    return `${name}(${value.byteLength})`;
  }

  if (depth === 2) {
    return isList ? "[…]" : `{…}`;
  }

  const parts = isList
    ? value.map(item => inspect(item, depth + 1))
    : Object.entries(value).map(([key, item]) => `${key}: ${inspect(item, depth + 1)}`);

  return isList ? `[${parts.join(", ")}]` : parts.length > 0 ? `{ ${parts.join(", ")} }` : "{}";
}

self.onmessage = async ({ data: { code, places } }: MessageEvent<Order>) => {
  const program = withImports(code, places);
  const address = URL.createObjectURL(new Blob([program], { type: "text/javascript" }));

  try {
    // Only what the program itself takes counts as its time
    await Promise.all(
      Object.values(places)
        .filter(place => program.includes(JSON.stringify(place)))
        .map(place => import(place)),
    );
    tell({ type: "start" });
    await import(address);
    tell({ type: "end" });
  } catch (error) {
    // The guides are for TypeScript too, but browsers do not know its types, and say something else about them
    const hint = error instanceof SyntaxError ? ". Only JavaScript works here, without types" : "";

    tell({ type: "end", error: `${String(error)}${hint}`, line: lineOf(error, address) });
  }
};

/** The first line of the program in what a browser says about an error. They all write it as "address:line:column". */
function lineOf(error: unknown, address: string): number | undefined {
  const { stack = "" } = error as Error;
  const start = stack.indexOf(`${address}:`);
  const line = start < 0 ? NaN : Number.parseInt(stack.slice(start + address.length + 1), 10);

  return Number.isNaN(line) ? undefined : line;
}
