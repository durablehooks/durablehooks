/**
 * What a docs site is, before any page is read: its title, the address it
 * is served under, and its navigation. The navigation is the table of
 * contents and the reading order at once: every page is in it exactly
 * once, and "previous" and "next" follow it.
 *
 * A page is named in the navigation by its source: the path of its
 * Markdown file under the content directory, without `.md`. `index` is the
 * site's first page, served at the base path itself; `guides/index` is
 * served at `<base>/guides`.
 */
import { Schema } from "effect";

/** A page's source name: `quickstart`, `guides/setup`, `index`. */
export const SourceName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/, {
    message:
      "Expected a page's source name: lower-case words separated by -, in folders separated by /, without .md",
  }),
);
export type SourceName = typeof SourceName.Type;

/**
 * Where the site is served: `/docs`, or `` for the root of an origin. It
 * starts with a slash and does not end with one.
 */
export const BasePath = Schema.String.check(
  Schema.isPattern(/^(?:\/[a-z0-9][a-z0-9._-]*)*$/, {
    message:
      "Expected a base path such as /docs: a slash before each segment, none at the end",
  }),
);

/** A heading in the sidebar and the pages under it, in reading order. */
export const NavigationGroup = Schema.Struct({
  title: Schema.NonEmptyString,
  pages: Schema.NonEmptyArray(SourceName),
});
export type NavigationGroup = typeof NavigationGroup.Type;

export const SiteDefinition = Schema.Struct({
  /** The site's name, after each page's title in a tab: `Quickstart · <title>`. */
  title: Schema.NonEmptyString,
  /** One line about the site, for `llms.txt` and pages without their own. */
  description: Schema.optionalKey(Schema.String),
  basePath: BasePath,
  /** Top-level folders served at the origin alongside the docs, e.g. /blog. */
  rootSections: Schema.optionalKey(Schema.Array(SourceName)),
  navigation: Schema.NonEmptyArray(NavigationGroup),
});
export type SiteDefinition = typeof SiteDefinition.Type;

/**
 * The fields a page may set between `---` fences at its top. The title is
 * required; it is optional here only so that a page without one fails the
 * build with a message that names it, not the parser's.
 */
export const Frontmatter = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
});

/** The address a source is served at under the base path. */
export const address = (basePath: string, source: string): string => {
  const path = source === "index" ? "" : source.replace(/\/index$/, "");
  return path === "" ? basePath || "/" : `${basePath}/${path}`;
};
