/** A value as consoles show it: only what is near the top, because pages lead to the whole document. */
export function inspect(value: unknown, depth = 0): string {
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

/** What `console.log()` writes for these values. */
export const lineOf = (values: unknown[]): string =>
  values.map(value => (typeof value === "string" ? value : inspect(value))).join(" ");
