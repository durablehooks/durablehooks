/**
 * A page of the docs, `/docs/...`: the kit's layout under the site's own
 * header and above its footer, with Docs marked as the page being read.
 * The page itself comes from the compiled manifest, by its address, and is
 * drawn with the views `Docs.ts` gives the kit.
 *
 * Like every page of the site it is rendered on the server and sent with no
 * script (`Render.ts`).
 */
import * as Manifest from "@durablehooks/docs-kit/Manifest";
import { DocsLayout } from "@durablehooks/docs-kit/views/DocsLayout";
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { docsSearchIndex } from "../../Head.ts";
import { SiteFooter } from "../components/SiteFooter.ts";
import { SkipLink } from "../components/SiteFrame.ts";
import { SiteHeader } from "../components/SiteHeader.ts";
import { views } from "../Docs.ts";
import { Links } from "../Links.ts";
import { cn } from "#lib/cn";

/** The page at an address, or a defect: `Render.ts` asks only for pages it has. */
const pageOf = (manifest: Manifest.Manifest, path: string) => {
  const page = Manifest.pageAt(manifest, path);
  if (page === undefined) {
    throw new Error(`There is no docs page at ${path}.`);
  }
  return page;
};

/**
 * A docs page's title and description, for its tab and a search engine:
 * the page's own description, else the site's, else its title.
 */
export const docsHead = (
  manifest: Manifest.Manifest,
  page: Manifest.Page,
): { readonly title: string; readonly description: string } => ({
  title: Manifest.documentTitle(manifest, page),
  description: page.description ?? manifest.description ?? page.title,
});

/**
 * The docs page at `path` of `manifest`. The manifest is a prop, not an
 * import, so a test renders pages it compiled itself.
 */
export const makeDocsPage = (manifest: Manifest.Manifest) =>
  Html.component({
    name: "DocsPage",
    props: Schema.Struct({
      links: Links,
      path: Schema.String,
      signUpOpen: Schema.optionalKey(Schema.Boolean),
    }),
    model: Schema.Struct({}),
    message: Schema.Never,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    head: ({ props }) => {
      const { title, description } = docsHead(
        manifest,
        pageOf(manifest, props.path),
      );
      return [
        Head.title(title),
        HtmlHead.lang("en"),
        HtmlHead.meta({ name: "description", content: description }),
      ];
    },
    view: (h) => {
      const { links, path, signUpOpen } = h.props;
      return DocsLayout(h, {
        manifest,
        page: pageOf(manifest, path),
        header: [
          SkipLink(h),
          SiteHeader(h, { links, current: "docs", signUpOpen }),
        ],
        // Lined up with the docs' columns, which run wider than a page of
        // the site's.
        footer: SiteFooter(h, { links, class: cn("max-w-7xl px-5") }),
        views,
        search: { index: docsSearchIndex },
      });
    },
  });
