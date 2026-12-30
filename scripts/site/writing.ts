const WRONG =
  /\b(?:anew|for good|vouch\w*|no reason to stop|goes on|go on|take away|takes away|take out|takes out|simply)\b|\b\w+n't\b/gi;

/** The words of a text that "Writing the documentation" in AGENTS.md replaces with others. */
export const wrongWordsOf = (text: string): string[] => text.match(WRONG) ?? [];
