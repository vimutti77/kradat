/** What the examples use of `node:fs`, in a worker: files come from the site, and go to the page. */

import type { Answer } from "./messages.ts";

const encoder = new TextEncoder();

export function readFileSync(name: string): Uint8Array {
  const request = new XMLHttpRequest();

  // The function has to wait, as in Node.js. Workers can do that, and the page goes on
  request.open("GET", new URL(name, import.meta.url), false);
  request.responseType = "arraybuffer";
  request.send();

  if (request.status !== 200) {
    throw new Error(
      `There is no file ${name} here, only bill.pdf, prices.pdf, form.pdf and logo.png`,
    );
  }

  return new Uint8Array(request.response as ArrayBuffer);
}

export function writeFileSync(name: string, data: Uint8Array | string): void {
  const answer: Answer = {
    type: "file",
    name,
    // A copy, because the program can go on with its own
    data: typeof data === "string" ? encoder.encode(data) : new Uint8Array(data),
  };

  self.postMessage(answer);
}
