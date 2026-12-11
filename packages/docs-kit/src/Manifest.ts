/**
 * A compiled docs site: every page, ready to render, and the navigation
 * between them. The compiler (`Compile.ts`) makes one at build time; a
 * server decodes it and renders pages from it, with no Markdown parser,
 * no highlighter and no file system.
 *
 * Its encoded form is plain JSON, so a build can write it to a file that a
 * Worker bundles. Decoding checks it again, URLs included: a manifest that
 * does not decode is a broken build, not a page to show.
 */
import { Markdown } from "@effect/ui/html";
import { Schema } from "effect";
import { HighlightedCode } from "./Code.ts";

/**
 * The ids the page layout gives its own elements. No heading takes one:
 * the compiler counts them as taken, so a heading called "Main" is
 * `#main-1`.
 */
export const reservedIds: ReadonlyArray<string> = [
  "main",
  "docs-navigation",
  "docs-outline",
  "docs-search-input",
  "docs-search-results",
  "docs-search-status",
];

/** A page as a link to it: where it is and what it is called. */
export const PageLink = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
});
export type PageLink = typeof PageLink.Type;

/** An entry of "On this page": a second- or third-level heading. */
export const OutlineEntry = Schema.Struct({
  level: Schema.Literals([2, 3]),
  id: Schema.String,
  text: Schema.String,
});
export type OutlineEntry = typeof OutlineEntry.Type;

/**
 * A stretch of a page under one heading, as plain text: what a search
 * index is built from. The part before the first heading has no id.
 */
export const Section = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  title: Schema.String,
  text: Schema.String,
});
export type Section = typeof Section.Type;

export const Page = Schema.Struct({
  /** Its name in the navigation: `quickstart`, `guides/setup`. */
  source: Schema.String,
  /** The file it was compiled from, relative to the content directory. */
  file: Schema.String,
  /** Its address: `/docs/guides/setup`. */
  path: Schema.String,
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  /** The title of the navigation group it is in. */
  group: Schema.String,
  /**
   * Its Markdown as written, without the frontmatter: what a reader that
   * wants text rather than a page is served (`MarkdownPages.ts`).
   */
  markdown: Schema.String,
  document: Markdown.Document,
  /** The id of every heading, in reading order (`Walk.ts`). */
  headingIds: Schema.Array(Schema.String),
  /** Every code block, highlighted, in reading order. */
  code: Schema.Array(HighlightedCode),
  outline: Schema.Array(OutlineEntry),
  previous: Schema.NullOr(PageLink),
  next: Schema.NullOr(PageLink),
  sections: Schema.Array(Section),
});
export type Page = typeof Page.Type;

export const NavigationGroup = Schema.Struct({
  title: Schema.String,
  pages: Schema.Array(PageLink),
});
export type NavigationGroup = typeof NavigationGroup.Type;

export const Manifest = Schema.Struct({
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  basePath: Schema.String,
  navigation: Schema.Array(NavigationGroup),
  /** In reading order. */
  pages: Schema.Array(Page),
});
export type Manifest = typeof Manifest.Type;
export type ManifestEncoded = typeof Manifest.Encoded;

/** A manifest from its JSON form. Throws when it is not one. */
export const decode: (input: unknown) => Manifest =
  Schema.decodeUnknownSync(Manifest);

/** A manifest as JSON, to write to a file. */
export const encode: (manifest: Manifest) => ManifestEncoded =
  Schema.encodeSync(Manifest);

/** The page at an address, if there is one. */
export const pageAt = (manifest: Manifest, path: string): Page | undefined =>
  manifest.pages.find((page) => page.path === path);

/** What a page's tab says: its title, then the site's. */
export const documentTitle = (manifest: Manifest, page: Page): string =>
  `${page.title} · ${manifest.title}`;
