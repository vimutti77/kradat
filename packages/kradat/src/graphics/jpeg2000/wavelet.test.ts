import { describe, expect, it } from "bun:test";

import { joinWavelet } from "./wavelet";

const area = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
});

describe("Wavelets", () => {
  // Such numbers are stored two times as large (F.3.6). OpenJPEG does not do that if something is
  // lost, so there is no file for it
  it("have half of a single number at an odd place", () => {
    for (const list of [Int32Array, Float32Array]) {
      const isReversible = list === Int32Array;
      const [even, odd] = [list.of(10, 20), list.of(10, 20)];
      const [evenColumn, oddColumn] = [list.of(10, 20), list.of(10, 20)];

      joinWavelet(even, area(0, 2, 2, 3), isReversible);
      joinWavelet(odd, area(0, 3, 2, 4), isReversible);
      joinWavelet(evenColumn, area(2, 0, 3, 2), isReversible);
      joinWavelet(oddColumn, area(3, 0, 4, 2), isReversible);
      expect([...odd]).toEqual([...even].map(value => value / 2));
      expect([...oddColumn]).toEqual([...evenColumn].map(value => value / 2));
      expect([...oddColumn]).toEqual([...odd]);
    }
  });

  it("go over in each other, whatever is stored for flat areas", () => {
    // Only the smaller image has something: 8 in every second place
    const flat = Float32Array.from({ length: 25 }, (_, i) => (i % 2 === 0 && i % 10 < 5 ? 8 : 0));
    const exact = Int32Array.from(flat);

    joinWavelet(flat, area(0, 0, 5, 5), false);
    joinWavelet(exact, area(0, 0, 5, 5), true);
    expect([...exact]).toEqual(Array.from({ length: 25 }, () => 8));
    expect([...flat].map(value => Math.round(value * 1000) / 1000)).toEqual([...exact]);
  });
});
