/** Data to compress, the same in every run. */

/** Bytes without any pattern */
export function noise(length: number, seed = 1): Uint8Array {
  let state = seed;

  return Uint8Array.from({ length }, () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;

    return state >>> 16;
  });
}

/** Symbol n occurs as often as the n-th Fibonacci number, which asks for very long codes */
export function fibonacci(symbols: number): Uint8Array {
  const out: number[] = [];

  for (let symbol = 0, a = 1, b = 1; symbol < symbols; symbol++) {
    out.push(...new Array<number>(a).fill(symbol));
    [a, b] = [b, a + b];
  }

  // Shuffled, so that no matches are found
  const random = noise(out.length * 2);

  return Uint8Array.from(
    [...out.entries()]
      .map(([i, value]) => [value, random[i * 2] * 256 + random[i * 2 + 1]])
      .sort((x, y) => x[1] - y[1]),
    ([value]) => value,
  );
}

const text = new TextEncoder().encode("the quick brown fox jumps over the lazy dog. ".repeat(200));

/** One for each thing that can go wrong when it is compressed */
export const FLATE_DATA: Record<string, Uint8Array> = {
  nothing: new Uint8Array(0),
  "one byte": Uint8Array.of(7),
  text,
  zeros: new Uint8Array(300_000),
  "bytes without any pattern, over more than one stored block": noise(150_000),
  "codes that would be longer than 15 bits": fibonacci(22),
  "a match at the largest distance": Uint8Array.from([
    ...text.subarray(0, 40),
    ...noise(32_768 - 40),
    ...text.subarray(0, 40),
  ]),
};
