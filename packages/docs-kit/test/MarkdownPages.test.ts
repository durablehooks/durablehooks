/** The docs as Markdown: each page beside its HTML, and all of them in one file. */
import { expect, test } from "bun:test";
import {
  llmsFullTxt,
  markdownPath,
  pageMarkdown,
} from "../src/MarkdownPages.ts";
import { manifest } from "./fixtures.ts";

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

test("a page is its title, its description, then its Markdown as written", () => {
  const markdown = pageMarkdown(pageAt("/docs"));

  expect(
    markdown.startsWith("# Welcome\n\nWhere to begin.\n\nRead the [setup]"),
  ).toBe(true);
  // As written: the directives and the table are the source's own.
  expect(markdown).toContain(':::Callout{tone="warning" title="Careful"}');
  expect(markdown).toContain("|:--|--:|");
  // Never the frontmatter.
  expect(markdown).not.toContain("title: Welcome");
  expect(markdown.endsWith("| 1 | 2 |\n")).toBe(true);
});

test("a page with no description goes straight from its title to its text", () => {
  expect(pageMarkdown(pageAt("/docs/reference"))).toBe(
    "# Reference\n\n## Main\n\nSee [home](/docs).\n",
  );
});

test("llms-full.txt is every page in reading order, each after a rule and its address", () => {
  const full = llmsFullTxt(manifest, { origin: "https://example.com/" });
  const starts = manifest.pages.map((page) =>
    full.indexOf(
      `---\n\nSource: https://example.com${page.path}\n\n# ${page.title}\n`,
    ),
  );

  expect(full.startsWith("# Kit\n\n> A site for the tests.\n\n")).toBe(true);
  expect(starts.every((start) => start > 0)).toBe(true);
  expect(starts).toEqual([...starts].sort((a, b) => a - b));
  for (const page of manifest.pages) {
    expect(full).toContain(pageMarkdown(page).trim());
  }
});
