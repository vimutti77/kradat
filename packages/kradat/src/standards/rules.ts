/** What a standard asks for */
export interface Rules {
  /** The part of PDF/A. Undefined for PDF/UA */
  archive: "2" | "3" | undefined;
  /** Whether there have to be tags. PDF/A asks less of them than PDF/UA */
  tags: boolean;
  /** Whether the file has to say which letters its glyphs are, so that text can be copied */
  letters: boolean;
}

const RULES = new Map<string, Rules>([
  ["PDF/A-2a", { archive: "2", tags: true, letters: true }],
  ["PDF/A-2b", { archive: "2", tags: false, letters: false }],
  ["PDF/A-2u", { archive: "2", tags: false, letters: true }],
  ["PDF/A-3a", { archive: "3", tags: true, letters: true }],
  ["PDF/A-3b", { archive: "3", tags: false, letters: false }],
  ["PDF/A-3u", { archive: "3", tags: false, letters: true }],
  ["PDF/UA-1", { archive: undefined, tags: true, letters: true }],
]);

/** The names of all standards that Kradat knows */
export const STANDARDS: readonly string[] = /* @__PURE__ */ (() => [...RULES.keys()])();

/** Undefined for a standard that Kradat does not know. */
export const rulesOf = (standard: string): Rules | undefined => RULES.get(standard);
