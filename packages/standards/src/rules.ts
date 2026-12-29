/** What a standard asks for */
export interface Rules {
  /** The part of PDF/A. Undefined for PDF/UA */
  archive: "2" | "3" | undefined;
  /** Whether there have to be tags. PDF/A asks less of them than PDF/UA */
  tags: boolean;
}

const RULES = new Map<string, Rules>([
  ["PDF/A-2a", { archive: "2", tags: true }],
  ["PDF/A-2u", { archive: "2", tags: false }],
  ["PDF/A-3a", { archive: "3", tags: true }],
  ["PDF/A-3u", { archive: "3", tags: false }],
  ["PDF/UA-1", { archive: undefined, tags: true }],
]);

/** Undefined for a standard that Kradat does not know. */
export const rulesOf = (standard: string): Rules | undefined => RULES.get(standard);
