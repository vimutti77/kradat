/** What the page and the worker tell each other. */

export interface Order {
  code: string;
  /** The address of each package */
  places: Record<string, string>;
}

export type Answer =
  /** Everything is loaded, and the program starts */
  | { type: "start" }
  | { type: "log"; level: "log" | "warn" | "error"; text: string }
  | { type: "file"; name: string; data: Uint8Array<ArrayBuffer> }
  | {
      type: "end";
      error?: string;
      /** Where the error is in the program, counted from 1, if the browser says it */
      line?: number;
    };
