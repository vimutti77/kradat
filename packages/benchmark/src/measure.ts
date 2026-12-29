/** Measures cases in the runtime that it runs in. Nothing here needs a certain one. */

export interface Case {
  name: string;
  run: () => unknown;
}

export interface Result {
  /** Milliseconds */
  time: number;
  /** Bytes of the file that the case gives, if it gives one */
  size?: number;
}

/** Milliseconds for each case. Engines translate code that runs often, so the first rounds say little */
const WARM_UP = 1000;
const DURATION = 2000;
const MIN_SAMPLES = 7;
/** Browsers round the time to a tenth of a millisecond, so nothing shorter than this is measured */
const MIN_TIME = 5;

/** What the cases give. If nobody took it, engines could leave the work out */
export let last: unknown;

/**
 * Measures the same cases of several versions of the code.
 *
 * @param versions The cases of each version, with the same names
 * @param names Those to measure. Leaves out what the first version does not have
 * @returns For each name, what each version takes
 */
export async function measureCases(
  versions: readonly (readonly Case[])[],
  names: readonly string[],
): Promise<Record<string, Result[]>> {
  const results: Record<string, Result[]> = {};

  for (const { name } of versions[0]) {
    if (names.includes(name)) {
      results[name] = await measure(
        versions.map(cases => cases.find(item => item.name === name)?.run ?? missing(name)),
      );
      // Browsers stop pages that never take a break
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  return results;
}

function missing(name: string): never {
  throw new Error(`Not every version has the case "${name}"`);
}

/**
 * The versions take turns, so that whatever else the computer does slows all of them down.
 *
 * It gives the median, which single slow rounds change less than the average.
 */
async function measure(runs: readonly (() => unknown)[]): Promise<Result[]> {
  const versions: { run: () => unknown; repeat: number; samples: number[]; size?: number }[] = [];

  for (const run of runs) {
    let [rounds, time] = [0, 0];

    while (time < WARM_UP) {
      time += await timeOf(run, 1);
      rounds++;
    }

    versions.push({
      run,
      repeat: Math.ceil(MIN_TIME / (time / rounds)),
      samples: [],
      ...(last instanceof Uint8Array && { size: last.length }),
    });
  }

  for (
    let total = 0;
    total < DURATION * versions.length || versions[0].samples.length < MIN_SAMPLES;
  ) {
    for (const { run, repeat, samples } of versions) {
      const time = await timeOf(run, repeat);

      samples.push(time / repeat);
      total += time;
    }

    // Each has to clean up after the other as often
    versions.reverse();
  }

  return runs.map(run => {
    const { samples, size } = versions.find(version => version.run === run)!;

    return { time: samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)], size };
  });
}

async function timeOf(run: () => unknown, repeat: number): Promise<number> {
  const start = performance.now();

  for (let i = 0; i < repeat; i++) {
    const result = run();

    last = result instanceof Promise ? await result : result;
  }

  return performance.now() - start;
}
