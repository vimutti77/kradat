/** Functions that calculate colors (ISO 32000-1, 7.10). */

import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { deref, type PdfDict, PdfStream, type PdfValue, toDict } from "../syntax/values";

export type PdfFunction = (inputs: readonly number[]) => number[];

const damaged = (what: string): PdfError =>
  new PdfError("invalid-file", `A function of the PDF file is damaged: ${what}`);

const clamp = (value: number, first = -Infinity, last = Infinity): number =>
  Math.min(Math.max(value, first), last);

/** From one range of numbers to another one */
const interpolate = (
  value: number,
  [from, to]: readonly number[],
  [first, last]: readonly number[],
): number => (from === to ? first : first + ((value - from) * (last - first)) / (to - from));

const pair = (values: readonly number[], index: number): [number, number] => [
  values[index * 2],
  values[index * 2 + 1],
];

/** Conditions of a program can be in each other */
const MAX_DEPTH = 64;
/** How many values a program can have at once (annex C) */
const MAX_STACK = 100;

/** @param known The functions that this one is a part of, and those that were read for it */
export function readFunction(
  value: PdfValue | undefined,
  known = new Map<PdfDict, PdfFunction | undefined>(),
): PdfFunction {
  const dict = toDict(value);
  const domain = dict?.numbers("Domain");
  const range = dict?.numbers("Range");

  if (!dict || !domain || domain.length < 2) {
    throw damaged("it does not tell what it takes");
  }

  if (known.has(dict)) {
    const found = known.get(dict);

    if (!found) {
      throw damaged("it is a part of itself");
    }

    return found;
  }

  known.set(dict, undefined);

  const stream = deref(value);
  let calculate: PdfFunction;

  switch (dict.number("FunctionType")) {
    case 0:
      if (!(stream instanceof PdfStream) || !range) {
        throw damaged("it has no samples");
      }

      calculate = readSamples(stream, domain, range);
      break;
    case 2: {
      const start = dict.numbers("C0") ?? [0];
      const end = dict.numbers("C1") ?? [1];
      const exponent = dict.number("N") ?? 1;

      calculate = ([input]) =>
        start.map((first, i) => first + input ** exponent * ((end[i] ?? first) - first));
      break;
    }
    case 3: {
      const parts = (dict.array("Functions") ?? []).map(part => readFunction(part, known));
      const bounds = dict.numbers("Bounds") ?? [];
      const encode = dict.numbers("Encode") ?? [];

      if (parts.length === 0 || bounds.length < parts.length - 1) {
        throw damaged("it has no parts");
      }

      calculate = ([input]) => {
        const found = bounds.slice(0, parts.length - 1).findIndex(bound => input < bound);
        const index = found < 0 ? parts.length - 1 : found;
        const from = index === 0 ? domain[0] : bounds[index - 1];
        const to = index === parts.length - 1 ? domain[1] : bounds[index];

        return parts[index]([
          interpolate(
            input,
            [from, to],
            encode.length > index * 2 + 1 ? pair(encode, index) : [0, 1],
          ),
        ]);
      };
      break;
    }
    case 4:
      if (!(stream instanceof PdfStream)) {
        throw damaged("it has no program");
      }

      calculate = readCalculator(new TextDecoder("latin1").decode(decodeStream(stream).data));
      break;
    default:
      throw damaged(`there is no type ${dict.number("FunctionType")}`);
  }

  const result: PdfFunction = inputs => {
    const outputs = calculate(inputs.map((input, i) => clamp(input, ...pair(domain, i))));

    return range
      ? Array.from({ length: range.length >> 1 }, (_, i) =>
          clamp(outputs[i] ?? 0, ...pair(range, i)),
        )
      : outputs;
  };

  known.set(dict, result);

  return result;
}

/** Values at the points of a grid, and between them (7.10.2). */
function readSamples(
  stream: PdfStream,
  domain: readonly number[],
  range: readonly number[],
): PdfFunction {
  const { dict } = stream;
  const { data } = decodeStream(stream);
  const inputs = domain.length >> 1;
  const outputs = range.length >> 1;
  const size = (dict.numbers("Size") ?? []).map(count => Math.max(1, Math.floor(count)));
  const bits = dict.number("BitsPerSample") ?? 8;
  const encode = dict.numbers("Encode") ?? size.flatMap(count => [0, count - 1]);
  const decode = dict.numbers("Decode") ?? range;
  const largest = 2 ** bits - 1;

  // Every input doubles the number of points around a color
  if (size.length !== inputs || inputs > 8 || !(bits >= 1 && bits <= 32)) {
    throw damaged("it does not tell the size of its samples");
  }

  const sample = (index: number): number => {
    let value = 0;

    if (bits % 8 === 0) {
      for (let i = 0; i < bits / 8; i++) {
        value = value * 256 + (data[(index * bits) / 8 + i] ?? 0);
      }
    } else {
      for (let bit = index * bits; bit < (index + 1) * bits; bit++) {
        value = value * 2 + (((data[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
      }
    }

    return value;
  };

  return values => {
    const places = size.map((count, i) =>
      clamp(interpolate(values[i], pair(domain, i), pair(encode, i)), 0, count - 1),
    );
    const sums = Array.from({ length: outputs }, () => 0);

    for (let corner = 0; corner < 1 << inputs; corner++) {
      let weight = 1;
      let index = 0;

      // The first input changes fastest
      for (let i = inputs - 1; i >= 0; i--) {
        const low = Math.floor(places[i]);
        const isHigh = (corner >> i) & 1;

        weight *= isHigh ? places[i] - low : 1 - (places[i] - low);
        index = index * size[i] + Math.min(low + isHigh, size[i] - 1);
      }

      if (weight > 0) {
        for (let i = 0; i < outputs; i++) {
          sums[i] += weight * sample(index * outputs + i);
        }
      }
    }

    return sums.map((sum, i) => interpolate(sum, [0, largest], pair(decode, i)));
  };
}

type Program = Array<number | string | Program>;

const RADIANS = Math.PI / 180;
const toTruth = (value: number): number => (value === 0 ? 0 : 1);

/** Operators that take two values, and leave one. Truth is 1 or 0 */
const TWO: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => (b === 0 ? 0 : a / b),
  idiv: (a, b) => (b === 0 ? 0 : Math.trunc(a / b)),
  mod: (a, b) => (b === 0 ? 0 : a % b),
  exp: (a, b) => a ** b,
  atan: (a, b) => (Math.atan2(a, b) / RADIANS + 360) % 360,
  and: (a, b) => a & b,
  or: (a, b) => a | b,
  xor: (a, b) => a ^ b,
  bitshift: (a, b) => (b < 0 ? a >> -b : a << b),
  eq: (a, b) => (a === b ? 1 : 0),
  ne: (a, b) => (a === b ? 0 : 1),
  gt: (a, b) => (a > b ? 1 : 0),
  ge: (a, b) => (a >= b ? 1 : 0),
  lt: (a, b) => (a < b ? 1 : 0),
  le: (a, b) => (a <= b ? 1 : 0),
};
const ONE: Record<string, (value: number) => number> = {
  abs: Math.abs,
  neg: value => -value,
  ceiling: Math.ceil,
  floor: Math.floor,
  // Halves go up, also below 0
  round: Math.round,
  truncate: Math.trunc,
  cvi: Math.trunc,
  cvr: value => value,
  sqrt: value => Math.sqrt(Math.max(value, 0)),
  sin: value => Math.sin(value * RADIANS),
  cos: value => Math.cos(value * RADIANS),
  ln: Math.log,
  log: Math.log10,
  // For numbers it would be another one, but nobody uses that for colors
  not: value => 1 - toTruth(value),
};
/** Operators that move the values around */
const STACK: Record<string, (stack: number[]) => void> = {
  pop: stack => void stack.pop(),
  dup: stack => void stack.push(stack.at(-1) ?? 0),
  exch: stack => void stack.push(...stack.splice(-2).reverse()),
  copy: stack => {
    const count = stack.pop() ?? 0;

    if (count > 0) {
      stack.push(...stack.slice(-count));
    }
  },
  index: stack => {
    const place = stack.pop() ?? 0;

    stack.push(stack.at(-1 - place) ?? 0);
  },
  roll: stack => {
    const steps = stack.pop() ?? 0;
    const count = stack.pop() ?? 0;

    if (count > 0) {
      const part = stack.splice(-count);
      const shift = ((steps % part.length) + part.length) % part.length;

      stack.push(...part.slice(part.length - shift), ...part.slice(0, part.length - shift));
    }
  },
};

/** A program in a small part of PostScript (7.10.5). It has no loops, so it always ends. */
function readCalculator(text: string): PdfFunction {
  const tokens = text.replace(/%.*/g, "").match(/[{}]|[^\s{}]+/g) ?? [];
  let at = 0;

  const readProgram = (depth: number): Program => {
    const program: Program = [];

    for (;;) {
      const token = tokens[at++];

      if (token === undefined || token === "}" || depth > MAX_DEPTH) {
        return program;
      }

      if (token === "{") {
        program.push(readProgram(depth + 1));
      } else if (token === "true" || token === "false") {
        program.push(token === "true" ? 1 : 0);
      } else {
        const number = Number(token);

        program.push(Number.isNaN(number) ? token : number);
      }
    }
  };

  const [program] = readProgram(0);

  if (!Array.isArray(program)) {
    throw damaged("it has no program");
  }

  return inputs => {
    const stack = [...inputs];

    runProgram(program, stack);

    return stack;
  };
}

function runProgram(program: Program, stack: number[]): void {
  for (const [i, step] of program.entries()) {
    if (typeof step === "number") {
      stack.push(step);
    } else if (typeof step !== "string") {
      // The parts of a condition, which are in front of it
      continue;
    } else if (step === "if" || step === "ifelse") {
      const [first, second] = [program[i - 2], program[i - 1]];
      const isTrue = stack.pop() !== 0;
      const chosen = step === "if" ? (isTrue ? second : undefined) : isTrue ? first : second;

      if (Array.isArray(chosen)) {
        runProgram(chosen, stack);
      }
    } else if (Object.hasOwn(TWO, step)) {
      const right = stack.pop() ?? 0;

      stack.push(TWO[step](stack.pop() ?? 0, right));
    } else if (Object.hasOwn(ONE, step)) {
      stack.push(ONE[step](stack.pop() ?? 0));
    } else if (Object.hasOwn(STACK, step)) {
      STACK[step](stack);
    } else {
      throw damaged(`there is no operator ${step}`);
    }

    if (stack.length > MAX_STACK) {
      throw damaged("its program has too many values");
    }
  }
}
