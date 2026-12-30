/** How often a method is called meanwhile. Times would differ from one computer to the next */
export function countCalls(prototype: object, name: string, run: () => unknown): number {
  const before = Object.getOwnPropertyDescriptor(prototype, name)!;
  const method: (...values: unknown[]) => unknown = before.value;
  let count = 0;

  Object.defineProperty(prototype, name, {
    ...before,
    value(...values: unknown[]) {
      count++;

      return method.apply(this, values);
    },
  });

  try {
    run();
  } finally {
    Object.defineProperty(prototype, name, before);
  }

  return count;
}
