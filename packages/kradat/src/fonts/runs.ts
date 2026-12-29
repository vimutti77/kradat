/** Texts by number: each list has those from its first number on. A space stands for none */
export type Runs = ReadonlyArray<readonly [first: number, texts: string | readonly string[]]>;

export function readRuns(runs: Runs, last = Infinity): Map<number, string> {
  const texts = new Map<number, string>();

  for (const [first, list] of runs) {
    for (const [i, text] of Array.from(list).entries()) {
      if (first + i <= last && text !== "" && (text !== " " || typeof list !== "string")) {
        texts.set(first + i, text);
      }
    }
  }

  return texts;
}
