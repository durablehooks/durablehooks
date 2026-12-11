/** The docs as Markdown: each page beside its HTML, and all of them in one file. */
import { expect, test } from "bun:test";
import {
  linkFor,
  llmsFullTxt,
  markdownPath,
  pageMarkdown,
} from "../src/MarkdownPages.ts";
import { manifest } from "./fixtures.ts";
import { MarkdownParser } from "@effect/ui/html";

const pageAt = (path: string) => {
  const page = manifest.pages.find((each) => each.path === path);
  if (page === undefined) throw new Error(`No page at ${path}`);
  return page;
};

test("a page's Markdown is at its address with .md added", () => {
  expect(markdownPath("/docs")).toBe("/docs.md");
  expect(markdownPath("/docs/guides/setup")).toBe("/docs/guides/setup.md");
  expect(markdownPath("/")).toBe("/index.md");
});

test("a page is its title, its description as a quote, then its text", () => {
  const markdown = pageMarkdown(manifest, pageAt("/docs"));

  expect(
    markdown.startsWith(
      "# Welcome\n\n> Where to begin.\n\nRead the [setup](/docs/guides/setup#install)",
    ),
  ).toBe(true);
  // Plain Markdown: the callout is a quote, the table is a table.
  expect(markdown).toContain("> **Warning: Careful**\n>\n> Mind the `step`.");
  expect(markdown).not.toContain(":::");
  expect(markdown).toContain("| :-- | --: |");
  // Never the frontmatter.
  expect(markdown).not.toContain("title: Welcome");
  expect(markdown.endsWith("| 1 | 2 |\n")).toBe(true);
});

test("a page with no description goes straight from its title to its text", () => {
  expect(pageMarkdown(manifest, pageAt("/docs/reference"))).toBe(
    "# Reference\n\n## Main\n\nSee [home](/docs).\n",
  );
});

test("with an origin, a path is whole and a docs page's leads to its Markdown", () => {
  const options = { origin: "https://example.com/" };
  const welcome = pageMarkdown(manifest, pageAt("/docs"), options);

  // A docs page, its fragment kept; a heading of the same page, left alone.
  expect(welcome).toContain(
    "[setup](https://example.com/docs/guides/setup.md#install)",
  );
  expect(welcome).toContain("[below](#usage)");
  expect(pageMarkdown(manifest, pageAt("/docs/reference"), options)).toContain(
    "[home](https://example.com/docs.md)",
  );
  const link = linkFor(manifest, "https://example.com");
  expect(link("/app/sign-in?next=1")).toBe(
    "https://example.com/app/sign-in?next=1",
  );
  expect(link("/docs/reference?x=1#main")).toBe(
    "https://example.com/docs/reference.md?x=1#main",
  );
  expect(link("https://other.example/docs")).toBe("https://other.example/docs");
  expect(link("//cdn.example/x")).toBe("//cdn.example/x");
  // With no origin, every link is as written.
  expect(linkFor(manifest, "")("/docs/reference#main")).toBe(
    "/docs/reference#main",
  );
});

test("llms-full.txt is every page in reading order, each after a rule and its address", () => {
  const options = { origin: "https://example.com/" };
  const full = llmsFullTxt(manifest, options);
  const starts = manifest.pages.map((page) =>
    full.indexOf(
      `---\n\nSource: https://example.com${page.path}\n\n# ${page.title}\n`,
    ),
  );

  expect(full.startsWith("# Kit\n\n> A site for the tests.\n\n")).toBe(true);
  expect(starts.every((start) => start > 0)).toBe(true);
  expect(starts).toEqual([...starts].sort((a, b) => a - b));
  for (const page of manifest.pages) {
    expect(full).toContain(pageMarkdown(manifest, page, options).trim());
  }
});

test("a title and a description are text, whatever they hold", () => {
  const page = {
    ...pageAt("/docs/reference"),
    title: "Keep #",
    description: "# Not a *heading*",
  };
  const markdown = pageMarkdown(manifest, page);
  const [heading, quote] = MarkdownParser.parseMarkdown(markdown).blocks;

  expect(heading).toMatchObject({
    _tag: "Heading",
    content: [{ _tag: "Text", value: "Keep #" }],
  });
  expect(quote).toMatchObject({
    _tag: "Blockquote",
    blocks: [
      {
        _tag: "Paragraph",
        content: [{ _tag: "Text", value: "# Not a *heading*" }],
      },
    ],
  });
  const full = llmsFullTxt({ ...manifest, title: "Kit #" });
  expect(full.startsWith("# Kit \\#\n")).toBe(true);
});
