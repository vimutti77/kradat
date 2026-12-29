import { describe, expect, it } from "bun:test";

import { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, type PdfValue } from "../syntax/values";
import { LayerRules } from "./layer-rules";

describe("Rules about layers", () => {
  const store = new ObjectStore();
  const layer = (name: string) => store.add(new PdfDict({ Type: PdfName.of(name) }));
  const [on, off, open, other] = ["OCG", "OCG", "OCG", "OCG"].map(layer);
  const [and, or, not] = ["And", "Or", "Not"].map(name => PdfName.of(name));
  const names = new Map<PdfValue, string>([
    ...([
      [on, "on"],
      [off, "off"],
      [open, "open"],
      [other, "other"],
    ] as const),
    ...([
      [and, "and"],
      [or, "or"],
      [not, "not"],
    ] as const),
  ]);
  const states = new Map([
    [on, true],
    [off, false],
  ]);
  const decide = (entries: Record<string, PdfValue>) => {
    const rules = new LayerRules(ref => states.get(ref));

    return read(rules.decide(new PdfDict({ Type: PdfName.of("OCMD"), ...entries })));
  };
  const read = (value: PdfValue): unknown =>
    Array.isArray(value) ? value.map(read) : (names.get(value) ?? value);

  it("say what is shown, and otherwise what that depends on", () => {
    expect(decide({ VE: [and, on, on] })).toBe(true);
    expect(decide({ VE: [and, on, off] })).toBe(false);
    expect(decide({ VE: [and, on, open] })).toBe("open");
    expect(decide({ VE: [and, off, open] })).toBe(false);
    expect(decide({ VE: [or, on, open] })).toBe(true);
    expect(decide({ VE: [or, off, open, other] })).toEqual(["or", "open", "other"]);
    expect(decide({ VE: [not, off] })).toBe(true);
    expect(decide({ VE: [not, [and, open, [or, off, other]]] })).toEqual([
      "not",
      ["and", "open", "other"],
    ]);
  });

  it("can be of the older kind", () => {
    const table: Record<string, unknown[]> = {
      AllOn: [true, false, false, "open"],
      AnyOn: [true, true, false, true],
      AnyOff: [false, true, true, ["not", "open"]],
      AllOff: [false, false, true, false],
    };

    for (const [P, results] of Object.entries(table)) {
      const layers = [
        [on, on],
        [on, off],
        [off, off],
        [on, open],
      ];

      expect(layers.map(OCGs => decide({ OCGs, P: PdfName.of(P) }))).toEqual(results);
    }

    // This is what counts if it does not say how
    expect([decide({ OCGs: [on, off] }), decide({ OCGs: off })]).toEqual([true, false]);
  });

  // Not one of no layers is shown, so everything was hidden (8.11.2.2)
  it("have no effect without layers", () => {
    expect(decide({})).toBe(true);
    expect(decide({ OCGs: [] })).toBe(true);
    expect(decide({ OCGs: [store.add(null), null], P: PdfName.of("AllOn") })).toBe(true);
  });

  it("come to an end in damaged files", () => {
    const circle: PdfValue[] = [or, off];
    const steps: PdfValue[] = [or, off];

    circle.push(circle, circle);
    // Each has the one before many times
    for (let i = 0, last: PdfValue = [or, off]; i < 9; i++) {
      last = [or, ...Array.from({ length: 20 }, () => last)];
      steps[1] = last;
    }

    expect(decide({ VE: circle })).toBe(true);
    expect(decide({ VE: steps })).toBe(true);
    expect(decide({ VE: [PdfName.of("Xor"), off] })).toBe(true);
  });
});
