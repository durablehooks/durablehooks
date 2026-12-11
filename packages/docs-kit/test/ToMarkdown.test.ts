/**
 * A parsed page written out as plain Markdown: the directives turned into
 * what Markdown has, and everything else read back as it was. Each case
 * parses what was written, with no directives allowed, and compares it to
 * the page it came from (`roundtrip.ts`).
 */
import { describe, expect, test } from "bun:test";
import { MarkdownParser } from "@effect/ui/html";
import { islands } from "../src/Islands.ts";
import { toMarkdown } from "../src/ToMarkdown.ts";
import { manifest } from "./fixtures.ts";
import { shape } from "./roundtrip.ts";

const parsed = (text: string) =>
  MarkdownParser.parseMarkdown(text, { islands });

/** Written out, then read back with no directive allowed, it is the same page. */
const readsBack = (text: string) => {
  const document = parsed(text);
  const written = toMarkdown(document);
  expect(written).not.toMatch(/^\s*:{3,}/m);
  expect(shape(MarkdownParser.parseMarkdown(written))).toEqual(shape(document));
  return written;
};

describe("the directives", () => {
  test("a callout is a blockquote led by its tone and title in bold", () => {
    expect(
      readsBack(
        [
          ':::Callout{tone="warning" title="Check the raw body"}',
          "Parse it **after** you verify.",
          "",
          "- one",
          "- two",
          ":::",
        ].join("\n"),
      ),
    ).toBe(
      [
        "> **Warning: Check the raw body**",
        ">",
        "> Parse it **after** you verify.",
        ">",
        "> - one",
        "> - two",
      ].join("\n"),
    );
    expect(readsBack(':::Callout{tone="tip"}\nA tip.\n:::')).toBe(
      "> **Tip**\n>\n> A tip.",
    );
  });

  test("steps and code groups are their contents, nested as deep as they go", () => {
    const written = readsBack(
      [
        "::::Steps",
        "### Install",
        "",
        ":::CodeGroup",
        "```bash [npm]",
        "npm install",
        "```",
        "```bash [bun]",
        "bun install",
        "```",
        ":::",
        "",
        "### Run",
        "",
        ':::Callout{tone="note"}',
        "Inside a step.",
        ":::",
        "::::",
      ].join("\n"),
    );
    expect(written).toBe(
      [
        "### Install",
        "",
        "```bash [npm]",
        "npm install",
        "```",
        "",
        "```bash [bun]",
        "bun install",
        "```",
        "",
        "### Run",
        "",
        "> **Note**",
        ">",
        "> Inside a step.",
      ].join("\n"),
    );
  });

  test("every page of a compiled site reads back as itself", () => {
    for (const page of manifest.pages) {
      const written = toMarkdown(page.document);
      expect(written).not.toContain(":::");
      expect(shape(MarkdownParser.parseMarkdown(written))).toEqual(
        shape(page.document),
      );
    }
  });
});

describe("what Markdown would read as syntax", () => {
  test("text keeps its stars, brackets, underscores and line starts", () => {
    readsBack(
      [
        "A \\*star\\*, a \\[bracket\\], snake_case, \\_edge\\_, a \\`tick\\`, a \\<tag\\> and &amp;copy;.",
        "\\# not a heading",
        "1\\. not a list",
        "\\- not an item",
        "\\> not a quote",
        "",
        "Under a line",
        "\\---",
      ].join("\n"),
    );
  });

  test("code keeps its backticks, and a code block its fences", () => {
    readsBack(
      [
        "Use `` a`b `` here, and `` `edge` ``.",
        "",
        "````md",
        "```js",
        "inner",
        "```",
        "````",
      ].join("\n"),
    );
  });

  test("lists, quotes, tables, links, images and breaks read back", () => {
    readsBack(
      [
        "3. three",
        "4. four, with more:",
        "",
        "   ```bash",
        "   dh listen",
        "   ```",
        "",
        "- *em*, **strong**, ~~struck~~",
        '- [a link](/docs/cli#flags "Flags") and ![an image](/a.png)',
        "",
        "> quoted",
        ">",
        "> > nested",
        "",
        "| left | centre | right |",
        "|:-----|:------:|------:|",
        "| a \\| b | `c` | d |",
        "",
        "first  ",
        "second",
        "",
        "---",
        "",
        "[spaced](<https://example.com/a b>)",
      ].join("\n"),
    );
  });
});

describe("what a naive writer would turn into other syntax", () => {
  test("tildes, a heading's closing hash and a bang before a link stay text", () => {
    readsBack("\\~\\~gone\\~\\~, about \\~5, and \\~\\~\\~ not a fence");
    readsBack("## foo \\#");
    readsBack("## \\#");
    readsBack("## C#");
    readsBack("Look\\![a link](/b), and wow!");
  });

  test("a link's address keeps an entity's text, and its title a final backslash", () => {
    readsBack("[a](https://example.com/?q=&amp;copy;) and [b](/x\\y)");
    readsBack('[a](/outside "trail\\\\") and ![b](/c.png "say \\"hi\\"")');
  });

  test("a code span keeps the spaces at its edges, and a fence its info string", () => {
    readsBack("Here `  x  `, and ` ` alone.");
    readsBack(["~~~bash [ab]`", "code", "~~~"].join("\n"));
    readsBack(["~~~~bash [a`b]", "~~~", "````", "~~~~"].join("\n"));
  });

  test("emphasis right after emphasis stays two", () => {
    readsBack("_a_*b*, **a**_b_, *a*__b__.");
  });

  test("a list straight after a list of its kind stays a list of its own", () => {
    readsBack(["1. a", "", "1) b", "", "1. c"].join("\n"));
    readsBack(["- a", "", "* b", "", "+ c"].join("\n"));
    readsBack(
      ["- a", "", "::::Steps", ":::CodeGroup", "* b", ":::", "::::"].join("\n"),
    );
  });
});

test("every link goes through what the caller gives", () => {
  const written = toMarkdown(parsed("[a](/x) and ![b](/y.png)"), {
    link: (url) => `https://example.com${url}`,
  });
  expect(written).toBe(
    "[a](https://example.com/x) and ![b](https://example.com/y.png)",
  );
});
