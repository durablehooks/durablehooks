/**
 * The docs as Markdown, for a reader that wants text rather than a page: a
 * language model, an agent, a script. Each page is served beside its HTML
 * at its address with `.md` added (https://llmstxt.org), as its title, its
 * description as a quote, and then its text; `llms-full.txt` is every page
 * so, in reading order.
 *
 * The text is the parsed page written out again (`ToMarkdown.ts`): plain
 * Markdown, with the kit's directives turned into what Markdown has, and
 * none of the frontmatter. With the site's origin, a link to a path is
 * made whole, and a link to a docs page leads to its Markdown, so a reader
 * of one file can follow it to the next; without one, links are as
 * written.
 *
 * The HTML page stays the page: these are alternates of it, which a page
 * names in its head, and a sitemap leaves out.
 */
import type { Manifest, Page } from "./Manifest.ts";
import { headingText, lineText, toMarkdown } from "./ToMarkdown.ts";

/**
 * Where a page's Markdown is: its address with `.md` added. A site at the
 * root of its origin serves its first page's at `/index.md`.
 */
export const markdownPath = (path: string): string =>
  path === "/" ? "/index.md" : `${path}.md`;

export interface Options {
  /** The site's origin, for whole addresses; none leaves links as written. */
  readonly origin?: string | undefined;
}

/** Text on one line, for a heading or a line of its own. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * A title and a description, as the heading and the quote under it, each
 * on one line and read as text: a title's `#` or a description's `*` is
 * theirs, never Markdown's.
 */
const head = (title: string, description: string | null): Array<string> => [
  `# ${headingText(oneLine(title))}`,
  "",
  ...(description === null ? [] : [`> ${lineText(oneLine(description))}`, ""]),
];

const originOf = (options: Options): string =>
  options.origin?.replace(/\/+$/, "") ?? "";

/**
 * What a link in a page's Markdown leads to. On `origin`, a path is made
 * whole, and a docs page's path becomes its Markdown's, its fragment kept.
 * Anything else (another site, a heading of the same page) is left alone.
 */
export const linkFor =
  (manifest: Manifest, origin: string) =>
  (url: string): string => {
    if (origin === "" || !url.startsWith("/") || url.startsWith("//")) {
      return url;
    }
    const cut = url.search(/[?#]/);
    const path = cut === -1 ? url : url.slice(0, cut);
    const rest = cut === -1 ? "" : url.slice(cut);
    const isPage = manifest.pages.some((page) => page.path === path);
    return `${origin}${isPage ? markdownPath(path) : path}${rest}`;
  };

/** A page as Markdown: its title as the heading, its description, its text. */
export const pageMarkdown = (
  manifest: Manifest,
  page: Page,
  options: Options = {},
): string =>
  [
    ...head(page.title, page.description),
    toMarkdown(page.document, { link: linkFor(manifest, originOf(options)) }),
    "",
  ].join("\n");

/**
 * Every page as Markdown, in reading order, after the site's title and
 * description. Each page starts after a rule with the address it is served
 * at, so a reader can tell where one ends and the next begins, and cite it.
 */
export const llmsFullTxt = (
  manifest: Manifest,
  options: Options = {},
): string => {
  const origin = originOf(options);
  const top = head(manifest.title, manifest.description).join("\n");
  const pages = manifest.pages.map(
    (page) =>
      `---\n\nSource: ${origin}${page.path}\n\n${pageMarkdown(manifest, page, options).trim()}\n`,
  );
  return [top, ...pages].join("\n");
};
