/** Runs an example, in a thread of its own. So the page goes on, and can stop it at any time. */

import { lineOf } from "./inspect.ts";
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
      text: lineOf(values),
    });
  };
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

    tell({ type: "end", error: `${String(error)}${hint}`, line: placeOf(error, address) });
  }
};

/** The first line of the program in what a browser says about an error. They all write it as "address:line:column". */
function placeOf(error: unknown, address: string): number | undefined {
  const { stack = "" } = error as Error;
  const start = stack.indexOf(`${address}:`);
  const line = start < 0 ? NaN : Number.parseInt(stack.slice(start + address.length + 1), 10);

  return Number.isNaN(line) ? undefined : line;
}
