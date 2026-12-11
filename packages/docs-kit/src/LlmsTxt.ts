/**
 * `llms.txt`: the site's table of contents as Markdown, for a language
 * model to read before it reads the pages (https://llmstxt.org). The
 * site's title, its description as a quote, then a section per navigation
 * group with a link to each page and what the page is about.
 *
 * Links are to each page's Markdown (`MarkdownPages.ts`), as the format
 * expects: a page's address with `.md` added. With an `origin`, they are
 * absolute, as the format prefers; without one they are paths on the
 * origin that serves the file.
 *
 * `llmsTxtSections` is the sections alone, for a site whose own
 * `llms.txt` lists the docs beside its other pages.
 */
import type { Manifest } from "./Manifest.ts";
import { markdownPath } from "./MarkdownPages.ts";

/** Text on one line: Markdown in a list item must not break it. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** A section per navigation group, each a list of its pages' Markdown. */
export const llmsTxtSections = (
  manifest: Manifest,
  options: { readonly origin?: string | undefined } = {},
): string => {
  const origin = options.origin?.replace(/\/+$/, "") ?? "";
  const descriptions = new Map(
    manifest.pages.map((page) => [page.path, page.description]),
  );
  const lines: Array<string> = [];
  for (const group of manifest.navigation) {
    lines.push(`## ${oneLine(group.title)}`, "");
    for (const page of group.pages) {
      const about = descriptions.get(page.path);
      lines.push(
        `- [${oneLine(page.title)}](${origin}${markdownPath(page.path)})${
          about === null || about === undefined ? "" : `: ${oneLine(about)}`
        }`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
};

export const llmsTxt = (
  manifest: Manifest,
  options: { readonly origin?: string | undefined } = {},
): string => {
  const lines = [`# ${oneLine(manifest.title)}`, ""];
  if (manifest.description !== null) {
    lines.push(`> ${oneLine(manifest.description)}`, "");
  }
  return `${lines.join("\n")}\n${llmsTxtSections(manifest, options)}`;
};
