/**
 * A code block as the compiler leaves it: its language, its title, and its
 * text cut into tokens, each named by what it is. The names are a small
 * fixed vocabulary, the same for every language, so a host colours a
 * keyword once and every language's keywords follow.
 *
 * Highlighting happens at build time (`Highlight.ts`). What a server or a
 * browser loads is this module: data, and no highlighter.
 */
import { Schema } from "effect";

/** What a token is. A token with no kind is plain text. */
export const TokenKind = Schema.Literals([
  "keyword",
  "string",
  "comment",
  "number",
  "constant",
  "function",
  "type",
  "property",
  "variable",
  "operator",
  "punctuation",
]);
export type TokenKind = typeof TokenKind.Type;

export const Token = Schema.Struct({
  kind: Schema.NullOr(TokenKind),
  text: Schema.String,
});
export type Token = typeof Token.Type;

export const HighlightedCode = Schema.Struct({
  /** The language the block was highlighted as; `null` for plain text. */
  language: Schema.NullOr(Schema.String),
  /** The title from the fence, as in ```` ```ts [config.ts] ````. */
  title: Schema.NullOr(Schema.String),
  tokens: Schema.Array(Token),
});
export type HighlightedCode = typeof HighlightedCode.Type;

/**
 * The title a fence's meta gives a block: the text in square brackets,
 * ```` ```bash [Install] ````.
 */
export const titleOf = (meta: string | undefined): string | null => {
  const found = meta === undefined ? null : /\[([^\]]+)\]/.exec(meta);
  return found?.[1]?.trim() ?? null;
};
