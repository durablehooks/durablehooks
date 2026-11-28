/**
 * Highlighting: the kit's few kinds of token, whatever the language, and
 * text that comes back exactly as it went in.
 */
import { describe, expect, test } from "bun:test";
import type { Token } from "../src/Code.ts";
import { highlight, isKnown } from "../src/Highlight.ts";

const kindsOf = (tokens: ReadonlyArray<Token>) =>
  Object.fromEntries(
    tokens
      .filter((token) => token.kind !== null)
      .map((token) => [token.text.trim(), token.kind]),
  );

describe("highlight", () => {
  test("keeps the text exactly", () => {
    const code = 'export const a = { b: "c" }; // d\nlet n = 1_000;\n';
    expect(
      highlight(code, "ts")
        .map((token) => token.text)
        .join(""),
    ).toBe(code);
  });

  test("TypeScript", () => {
    const kinds = kindsOf(
      highlight(
        'import { x } from "y";\nconst n: number = f(2); // note',
        "ts",
      ),
    );
    expect(kinds).toMatchObject({
      import: "keyword",
      const: "keyword",
      '"y"': "string",
      number: "type",
      f: "function",
      "2": "number",
      "// note": "comment",
      ";": "punctuation",
    });
  });

  test("JSON", () => {
    const kinds = kindsOf(
      highlight('{"a": "b", "n": 1, "ok": true, "x": null}', "json"),
    );
    expect(kinds).toMatchObject({
      '"a"': "property",
      '"b"': "string",
      "1": "number",
      true: "constant",
      null: "constant",
    });
  });

  test("shell: the first word of each command is the command, and only it", () => {
    const tokens = highlight(
      "NAME=1 bun dh tail --json   # watch\ncurl -s x | jq . && bun install \\\n  --frozen",
      "bash",
    );
    const commands = tokens
      .filter((token) => token.kind === "function")
      .map((token) => token.text);
    expect(commands).toEqual(["bun", "curl", "jq", "bun"]);
    expect(kindsOf(tokens)).toMatchObject({
      NAME: "variable",
      "--json": "variable",
      "# watch": "comment",
    });
  });

  test("plain text, and no language at all, stay one plain token", () => {
    expect(highlight("a < b", "text")).toEqual([{ kind: null, text: "a < b" }]);
    expect(highlight("a < b", null)).toEqual([{ kind: null, text: "a < b" }]);
    expect(highlight("", null)).toEqual([]);
  });

  test("neighbours of one kind are one token", () => {
    const tokens = highlight("a  b", "text");
    expect(tokens).toHaveLength(1);
    for (const [first, second] of tokens
      .slice(0, -1)
      .map((token, at) => [token, tokens[at + 1]])) {
      expect(first?.kind).not.toBe(second?.kind);
    }
  });

  test("knows the languages a page may name, and no others", () => {
    for (const language of [
      "bash",
      "sh",
      "shell",
      "ts",
      "typescript",
      "json",
      "text",
    ]) {
      expect(isKnown(language)).toBe(true);
    }
    expect(isKnown("rust")).toBe(false);
  });
});
