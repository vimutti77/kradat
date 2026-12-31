/**
 * Stands in for `bun:test` where the tests run on something else than Bun.
 *
 * It has the matchers the tests use, and no others: add one here when a test needs it.
 */

import { mock } from "node:test";
import { isDeepStrictEqual } from "node:util";

export {
  after as afterAll,
  afterEach,
  before as beforeAll,
  beforeEach,
  describe,
  it,
  test,
} from "node:test";

/** Stops the clock at a time. Without one, it goes on as usual */
export function setSystemTime(now?: Date): void {
  mock.timers.reset();

  if (now) {
    mock.timers.enable({ apis: ["Date"], now });
  }
}

type Check = (...args: any[]) => boolean;

/** Each gives whether the value passes. `not` turns the result around. */
const MATCHERS = {
  toBe: (value: unknown, expected: unknown) => Object.is(value, expected),
  toBeCloseTo: (value: number, expected: number, digits = 2) =>
    Math.abs(value - expected) < 10 ** -digits / 2,
  toBeDefined: (value: unknown) => value !== undefined,
  toBeGreaterThan: (value: number, limit: number) => value > limit,
  toBeInstanceOf: (value: unknown, type: new (...args: any[]) => unknown) => value instanceof type,
  toBeLessThan: (value: number, limit: number) => value < limit,
  toBeNull: (value: unknown) => value === null,
  toBeUndefined: (value: unknown) => value === undefined,
  toContain: (value: string | unknown[], item: any) => value.includes(item),
  toEqual: (value: unknown, expected: unknown) =>
    isDeepStrictEqual(withoutUndefined(value), withoutUndefined(expected)),
  toHaveLength: (value: { length: number }, length: number) => value.length === length,
  toMatch: (value: string, pattern: string | RegExp) =>
    typeof pattern === "string" ? value.includes(pattern) : pattern.test(value),
  toMatchObject: (value: any, expected: object) =>
    Object.entries(expected).every(([name, part]) => isDeepStrictEqual(value?.[name], part)),
} satisfies Record<string, Check>;

/** Entries that are undefined count as missing, as they do in Bun */
function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutUndefined);
  }

  return typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) => [key, withoutUndefined(item)]),
      )
    : value;
}

type Matchers = Record<string, (...args: unknown[]) => unknown>;

/** A part of the message, or a pattern for it, or properties of the error */
function errorMatches(error: unknown, expected: unknown): boolean {
  if (expected === undefined) {
    return true;
  }

  if (typeof expected === "function") {
    return error instanceof expected;
  }

  const message = error instanceof Error ? error.message : String(error);

  return expected instanceof RegExp
    ? expected.test(message)
    : typeof expected === "string" && message.includes(expected);
}

function matchersFor(value: unknown, negated: boolean): Matchers {
  const matchers: Matchers = {};

  const verdict = (name: string, passed: boolean, details: unknown[]): void => {
    if (passed === negated) {
      throw Object.assign(new Error(`expect().${negated ? "not." : ""}${name}() failed`), {
        actual: value,
        expected: details[0],
      });
    }
  };

  for (const [name, check] of Object.entries<Check>(MATCHERS)) {
    matchers[name] = (...args) => verdict(name, check(value, ...args), args);
  }

  matchers.toThrow = expected => {
    let thrown: { error: unknown } | undefined;

    try {
      (value as () => void)();
    } catch (error) {
      thrown = { error };
    }

    verdict("toThrow", thrown !== undefined && errorMatches(thrown.error, expected), [expected]);
  };

  return matchers;
}

export function expect(
  value: unknown,
): Matchers & Record<"not" | "rejects" | "resolves", Matchers> {
  const settled = (rejected: boolean): Matchers =>
    new Proxy(
      {},
      {
        get:
          (_, name: string) =>
          async (...args: unknown[]) => {
            const result = await Promise.resolve(value).then(
              item => ({ item, rejected: false }),
              (item: unknown) => ({ item, rejected: true }),
            );

            if (result.rejected !== rejected) {
              throw new Error(`The promise was ${rejected ? "not " : ""}rejected`, {
                cause: result.item,
              });
            }

            const { item } = result;

            matchersFor(
              name === "toThrow"
                ? () => {
                    throw item;
                  }
                : item,
              false,
            )[name](...args);
          },
      },
    );

  return Object.assign(matchersFor(value, false), {
    not: matchersFor(value, true),
    rejects: settled(true),
    resolves: settled(false),
  }) as ReturnType<typeof expect>;
}
