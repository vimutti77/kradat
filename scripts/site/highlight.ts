/** Colors for the code of the examples, in the pages and while somebody changes it. */

const TOKENS =
  /(?<comment>\/\/.*|\/\*[^]*?\*\/)|(?<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(?<keyword>(?<![.\w])(?:as|async|await|break|case|catch|class|const|continue|else|export|for|from|function|if|import|in|instanceof|let|new|of|return|switch|throw|try|while)\b(?!:))|(?<value>\b(?:\d[\w.]*|true|false|null|undefined)\b)/g;

export interface Token {
  /** Not there for names and signs */
  kind?: "comment" | "string" | "keyword" | "value";
  text: string;
}

/**
 * The parts of TypeScript code, which together are all of it. The examples are short, so this does not have to know all
 * of the language: a regular expression with a quote in it looks like the start of a text.
 */
export function tokensOf(code: string): Token[] {
  const tokens: Token[] = [];
  let end = 0;

  for (const match of code.matchAll(TOKENS)) {
    const [kind] = Object.entries(match.groups!).find(([, text]) => text !== undefined)!;

    tokens.push(
      { text: code.slice(end, match.index) },
      { kind: kind as Token["kind"], text: match[0] },
    );
    end = match.index + match[0].length;
  }

  return [...tokens, { text: code.slice(end) }].filter(({ text }) => text);
}

/** `Bun.escapeHTML()` is not there in browsers. */
const escape = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const highlight = (code: string): string =>
  tokensOf(code)
    .map(({ kind, text }) => (kind ? `<span class="${kind}">${escape(text)}</span>` : escape(text)))
    .join("");
