/**
 * Syntax highlighting, at build time only. Prism cuts a block into tokens,
 * and each of Prism's token names is mapped onto the kit's own vocabulary
 * (`Code.ts`), so what a page carries is a few kinds of span and never a
 * highlighter or a colour.
 *
 * Prism was chosen for its public `tokenize`, which returns a tree rather
 * than markup to take apart again, and because it is plain JavaScript with
 * no dependencies: about 2 MB installed, of which this loads four
 * languages. It is never imported by a module a server or browser loads.
 *
 * The languages are the ones a page may name: shell, TypeScript (and
 * JavaScript), JSON, and plain text. Any other name fails the build
 * (`Compile.ts`), so a typo cannot quietly turn a block grey.
 */
import Prism from "prismjs";
// Prism's languages register themselves on the `Prism` the core module
// puts on the global object, so they are loaded after it, for that alone.
import "prismjs/components/prism-typescript.js";
import "prismjs/components/prism-bash.js";
import "prismjs/components/prism-json.js";
import type { Token, TokenKind } from "./Code.ts";

/** The language names a fence may use, by the grammar each one means. */
const grammars: Readonly<Record<string, string>> = {
  bash: "bash",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  ts: "typescript",
  typescript: "typescript",
  js: "javascript",
  javascript: "javascript",
  json: "json",
};

/** Names for a block that is not to be highlighted. */
const plain = new Set(["text", "txt", "plaintext"]);

/** The names a fence may give, for an error that lists them. */
export const languages: ReadonlyArray<string> = [
  ...Object.keys(grammars),
  ...plain,
];

/** Whether a fence may name this language. */
export const isKnown = (language: string): boolean =>
  Object.hasOwn(grammars, language) || plain.has(language);

/** Prism's token names, by the kind each one is. */
const kinds: Readonly<Record<string, TokenKind>> = {
  comment: "comment",
  prolog: "comment",
  doctype: "comment",
  cdata: "comment",
  shebang: "comment",
  keyword: "keyword",
  important: "keyword",
  atrule: "keyword",
  rule: "keyword",
  string: "string",
  char: "string",
  "template-string": "string",
  regex: "string",
  url: "string",
  "attr-value": "string",
  number: "number",
  boolean: "constant",
  constant: "constant",
  null: "constant",
  symbol: "constant",
  function: "function",
  "function-variable": "function",
  method: "function",
  "class-name": "type",
  namespace: "type",
  property: "property",
  "attr-name": "property",
  key: "property",
  variable: "variable",
  parameter: "variable",
  "assign-left": "variable",
  environment: "variable",
  operator: "operator",
  entity: "operator",
  punctuation: "punctuation",
  "template-punctuation": "punctuation",
  "interpolation-punctuation": "punctuation",
};

/** A shell's builtins (`echo`, `cd`) are commands, as any other is. */
const languageKinds: Readonly<
  Record<string, Readonly<Record<string, TokenKind>>>
> = {
  bash: { builtin: "function" },
  typescript: { builtin: "type" },
  javascript: {},
  json: {},
};

const kindOf = (grammar: string, token: Prism.Token): TokenKind | undefined => {
  const names = [
    token.type,
    ...(Array.isArray(token.alias)
      ? token.alias
      : token.alias === undefined
        ? []
        : [token.alias]),
  ];
  for (const name of names) {
    const kind = languageKinds[grammar]?.[name] ?? kinds[name];
    if (kind !== undefined) {
      return kind;
    }
  }
  return undefined;
};

/** Prism's tree as a flat list: an inner token's kind wins over its parent's. */
const flatten = (
  grammar: string,
  stream: Prism.TokenStream,
  inherited: TokenKind | null,
  into: Array<Token>,
): void => {
  if (typeof stream === "string") {
    into.push({ kind: inherited, text: stream });
    return;
  }
  if (Array.isArray(stream)) {
    for (const each of stream) {
      flatten(grammar, each, inherited, into);
    }
    return;
  }
  flatten(grammar, stream.content, kindOf(grammar, stream) ?? inherited, into);
};

/**
 * In a shell, the first word of each command is the command: `bun` in
 * `bun install`, `curl` after a `|`. Prism knows only a list of common
 * ones, so the rest are found here, in the plain text it leaves.
 */
const markCommands = (tokens: ReadonlyArray<Token>): Array<Token> => {
  const marked: Array<Token> = [];
  let atStart = true;
  // A line that ends in `\` goes on with the same command.
  let continued = false;
  for (const token of tokens) {
    // Prism calls a word in its list of commands one wherever it is:
    // `install` in `bun install`, `tail` in `dh tail`. Only the first is.
    if (token.kind === "function" && !atStart) {
      marked.push({ kind: null, text: token.text });
      continued = token.text.trimEnd().endsWith("\\");
      continue;
    }
    if (token.kind !== null) {
      marked.push(token);
      if (token.kind === "operator" || token.kind === "punctuation") {
        // `|`, `&&` and `;` start a command. The `=` of `NAME=value`
        // before one does not end the wait for it.
        if (/[|&;]/.test(token.text)) {
          atStart = true;
        } else if (token.text.trim() !== "=") {
          atStart = false;
        }
      } else if (token.kind !== "variable" && token.kind !== "number") {
        atStart = false;
      }
      continued = token.text.trimEnd().endsWith("\\");
      continue;
    }
    // Plain text: words, and the space and newlines between them.
    for (const piece of token.text.split(/(\s+)/)) {
      if (piece === "") {
        continue;
      }
      if (/^\s+$/.test(piece)) {
        marked.push({ kind: null, text: piece });
        if (piece.includes("\n") && !continued) {
          atStart = true;
        }
        continue;
      }
      marked.push({ kind: atStart ? "function" : null, text: piece });
      atStart = false;
      continued = piece.endsWith("\\");
    }
  }
  return marked;
};

/** Neighbours of one kind become one token, so a page carries fewer spans. */
const merge = (tokens: ReadonlyArray<Token>): Array<Token> => {
  const merged: Array<Token> = [];
  for (const token of tokens) {
    const last = merged.at(-1);
    if (last !== undefined && last.kind === token.kind) {
      merged[merged.length - 1] = {
        kind: last.kind,
        text: last.text + token.text,
      };
    } else if (token.text !== "") {
      merged.push(token);
    }
  }
  return merged;
};

/**
 * A block's text as tokens. `language` must be one `isKnown` accepts, or
 * none for plain text.
 */
export const highlight = (
  code: string,
  language: string | null,
): Array<Token> => {
  const grammar = language === null ? undefined : grammars[language];
  const rules = grammar === undefined ? undefined : Prism.languages[grammar];
  if (grammar === undefined || rules === undefined) {
    return code === "" ? [] : [{ kind: null, text: code }];
  }
  const tokens: Array<Token> = [];
  flatten(grammar, Prism.tokenize(code, rules), null, tokens);
  return merge(grammar === "bash" ? markCommands(tokens) : tokens);
};
