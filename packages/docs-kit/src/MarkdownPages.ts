/**
 * The docs as Markdown, for a reader that wants text rather than a page: a
 * language model, an agent, a script. Each page is served beside its HTML
 * at its address with `.md` added (https://llmstxt.org), as its title, its
 * description and then the Markdown it was written in; `llms-full.txt` is
 * every page so, in reading order.
 *
 * The HTML page stays the page: these are alternates of it, which a page
 * names in its head, and a sitemap leaves out.
 */
import type { Manifest, Page } from "./Manifest.ts";

/**
 * Where a page's Markdown is: its address with `.md` added. A site at the
 * root of its origin serves its first page's at `/index.md`.
 */
export const markdownPath = (path: string): string =>
  path === "/" ? "/index.md" : `${path}.md`;

/** Text on one line, for a heading or a line of its own. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** A page as Markdown: its title as the heading, its description, its text. */
export const pageMarkdown = (page: Page): string =>
  [
    `# ${oneLine(page.title)}`,
    "",
    ...(page.description === null ? [] : [oneLine(page.description), ""]),
    page.markdown.trim(),
    "",
  ].join("\n");

/**
 * Every page as Markdown, in reading order, after the site's title and
 * description. Each page starts after a rule with the address it is served
 * at, so a reader can tell where one ends and the next begins, and cite it.
 */
export const llmsFullTxt = (
  manifest: Manifest,
  options: { readonly origin?: string | undefined } = {},
): string => {
  const origin = options.origin?.replace(/\/+$/, "") ?? "";
  const head = [
    `# ${oneLine(manifest.title)}`,
    "",
    ...(manifest.description === null
      ? []
      : [`> ${oneLine(manifest.description)}`, ""]),
  ].join("\n");
  const pages = manifest.pages.map(
    (page) =>
      `---\n\nSource: ${origin}${page.path}\n\n${pageMarkdown(page).trim()}\n`,
  );
  return [head, ...pages].join("\n");
};
