/**
 * `llms.txt`: the site's table of contents as Markdown, for a language
 * model to read before it reads the pages (https://llmstxt.org). The
 * site's title, its description as a quote, then a section per navigation
 * group with a link to each page and what the page is about.
 *
 * Links are the pages' addresses. With an `origin`, they are absolute, as
 * the format prefers; without one they are paths on the origin that
 * serves the file.
 */
import type { Manifest } from "./Manifest.ts";

/** Text on one line: Markdown in a list item must not break it. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export const llmsTxt = (
  manifest: Manifest,
  options: { readonly origin?: string | undefined } = {},
): string => {
  const origin = options.origin?.replace(/\/+$/, "") ?? "";
  const descriptions = new Map(
    manifest.pages.map((page) => [page.path, page.description]),
  );
  const lines = [`# ${oneLine(manifest.title)}`, ""];
  if (manifest.description !== null) {
    lines.push(`> ${oneLine(manifest.description)}`, "");
  }
  for (const group of manifest.navigation) {
    lines.push(`## ${oneLine(group.title)}`, "");
    for (const page of group.pages) {
      const about = descriptions.get(page.path);
      lines.push(
        `- [${oneLine(page.title)}](${origin}${page.path})${
          about === null || about === undefined ? "" : `: ${oneLine(about)}`
        }`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
};
