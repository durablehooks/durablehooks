/**
 * A page of the docs, `/docs/...`: the kit's layout under the site's own
 * header and above its footer, with Docs marked as the page being read.
 * The page itself comes from the compiled manifest, by its address, and is
 * drawn with the views `Docs.ts` gives the kit.
 *
 * Blog and comparison articles keep their own navigation and use the same Markdown renderer.
 */
import * as Manifest from "@durablehooks/docs-kit/Manifest";
import { Article } from "@durablehooks/docs-kit/views/Article";
import { Pager } from "@durablehooks/docs-kit/views/Pager";
import { SiteFrame } from "../components/SiteFrame.ts";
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
      const page = pageOf(manifest, path);
      const collection = path.split("/")[1];
      const localPage = {
        ...page,
        previous:
          page.previous?.path.split("/")[1] === collection
            ? page.previous
            : null,
        next: page.next?.path.split("/")[1] === collection ? page.next : null,
      };
      if (collection === "blog" || collection === "compare") {
        const index = path === "/" + collection;
        return SiteFrame(h, {
          links,
          signUpOpen,
          current: collection,
          children: h.article
            .attr("data-collection", collection)
            .class(
              cn(
                "mx-auto px-5 py-16",
                index || collection === "compare" ? "max-w-site" : "max-w-3xl",
              ),
            )
            .children(
              !index &&
                h.a
                  .attr("href", links[collection])
                  .class(cn("text-sm text-muted-foreground hover:underline"))
                  .children(
                    collection === "blog"
                      ? "← Engineering blog"
                      : "← All comparisons",
                  ),
              h.h1
                .class(
                  cn(
                    "mt-4 max-w-4xl text-5xl font-semibold tracking-tight text-balance max-sm:text-3xl",
                  ),
                )
                .children(page.title),
              h.p
                .class(cn("mt-5 mb-10 max-w-2xl text-lg text-muted-foreground"))
                .children(page.description),
              h.div
                .attrs({
                  "data-slot": "docs-body",
                  "data-index": index ? collection : undefined,
                })
                .class(cn("text-base leading-relaxed"))
                .children(Article(h, { page, views })),
              Pager(h, { page: localPage }),
            ),
        });
      }
      return DocsLayout(h, {
        manifest,
        page: localPage,
        class: cn(
          path === "/docs" || path === "/docs/guides"
            ? "docs-directory"
            : undefined,
        ),
        header: [
          SkipLink(h),
          SiteHeader(h, { links, current: "docs", signUpOpen }),
        ],
        // Lined up with the docs' columns, which run wider than a page of
        // the site's.
        footer: SiteFooter(h, { links, class: cn("max-w-7xl px-5") }),
        views: {
          ...views,
          Actions: (html, doc) =>
            html.div
              .class(
                cn(
                  "mb-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground sm:float-right",
                ),
              )
              .children(
                html.button
                  .attrs({
                    type: "button",
                    hidden: "",
                    "data-copy-page": doc.path + ".md",
                  })
                  .class(
                    cn(
                      "cursor-pointer rounded-md border px-3 py-1.5 hover:bg-muted",
                    ),
                  )
                  .children("Copy Markdown"),
                html.a
                  .attr("href", doc.path + ".md")
                  .class(cn("hover:underline"))
                  .children("View source"),
                html.button
                  .attrs({
                    type: "button",
                    hidden: "",
                    "data-theme-toggle": "",
                  })
                  .class(cn("cursor-pointer hover:underline"))
                  .children("Theme"),
              ),
        },
        search: { index: docsSearchIndex },
      });
    },
  });
