/**
 * A whole docs page: the host's header, then the navigation down the left,
 * the article in the middle with the way to the next page at its foot, and
 * "On this page" down the right, then the host's footer.
 *
 * On a narrow screen the navigation folds into a `details` above the
 * article, which opens and closes with no script, and the outline is left
 * out. The columns on the sides stay in view as the page scrolls, below
 * the host's header (`--docs-header-height`).
 *
 * The page's title is its one first-level heading, and its description the
 * line under it. The article is the document's `main`, `#main`, for the
 * host's link past its header.
 *
 * With `search`, the page has a search control at the top of the
 * navigation (beside "Menu" on a narrow screen) and the search dialog.
 * They, the code blocks' copy buttons and the outline's current entry
 * come alive with the docs script (`client/docs.ts`); without it the page
 * reads the same, and shows none of those controls.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Manifest, Page } from "../Manifest.ts";
import { Announcer } from "./Announcer.ts";
import { Article, type ArticleViews } from "./Article.ts";
import { cx } from "./cx.ts";
import { Outline } from "./Outline.ts";
import { Pager } from "./Pager.ts";
import { SearchButton, SearchDialog } from "./Search.ts";
import { Sidebar } from "./Sidebar.ts";

/** Every view of a page, each of which a host can replace. */
export interface DocsViews<Msg> extends ArticleViews<Msg> {
  readonly Actions: (h: Html.H<Msg>, page: Page) => View.Content<Msg>;
  readonly Sidebar: (
    h: Html.H<Msg>,
    options: { readonly manifest: Manifest; readonly current: string },
  ) => View.Content<Msg> | undefined;
  readonly Outline: (
    h: Html.H<Msg>,
    options: { readonly page: Page },
  ) => View.Content<Msg> | undefined;
  readonly Pager: (
    h: Html.H<Msg>,
    options: { readonly page: Page },
  ) => View.Content<Msg> | undefined;
  readonly SearchButton: (
    h: Html.H<Msg>,
    options: { readonly class?: string | undefined },
  ) => View.Content<Msg>;
  readonly SearchDialog: (
    h: Html.H<Msg>,
    options: { readonly index: string },
  ) => View.Content<Msg>;
}

export const DocsLayout = <
  Msg,
  // Left out, there is no header or footer, and nothing they require.
  Header extends View.Input<Msg, unknown> = never,
  Footer extends View.Input<Msg, unknown> = never,
>(
  h: Html.H<Msg>,
  options: {
    readonly manifest: Manifest;
    readonly page: Page;
    readonly header?: Header | undefined;
    readonly footer?: Footer | undefined;
    readonly views?: Partial<DocsViews<Msg>> | undefined;
    /**
     * Where the search index is served. With it, the page has a search
     * control (shown by the docs script) and its dialog; without it, none.
     */
    readonly search?: { readonly index: string } | undefined;
    readonly class?: string | undefined;
  },
) => {
  const { manifest, page, search } = options;
  const sidebar = options.views?.Sidebar ?? Sidebar;
  const outline = options.views?.Outline ?? Outline;
  const pager = options.views?.Pager ?? Pager;
  const searchButton = options.views?.SearchButton ?? SearchButton;
  const searchDialog = options.views?.SearchDialog ?? SearchDialog;

  return h.div.class(cx("flex min-h-screen flex-col", options.class)).children(
    options.header,
    h.div
      .class(
        cx(
          "mx-auto flex w-full max-w-7xl flex-1 gap-10 px-5 max-lg:gap-8 max-sm:px-4",
        ),
      )
      .children(
        h.div
          .attr("data-slot", "docs-sidebar")
          .class(cx("w-56 shrink-0 max-md:hidden"))
          .children(
            h.div
              .class(cx("docs-sticky py-8"))
              .children(
                search !== undefined && searchButton(h, { class: cx("mb-5") }),
                sidebar(h, { manifest, current: page.path }),
              ),
          ),
        h.main
          .attr("id", "main")
          .class(cx("min-w-0 flex-1 pt-8 pb-16"))
          .children(
            h.div.class(cx("mb-6 flex items-start gap-2 md:hidden")).children(
              h.details
                .attr("data-slot", "docs-menu")
                .class(cx("min-w-0 flex-1 rounded-lg border"))
                .children(
                  h.summary
                    .class(
                      cx(
                        "cursor-pointer px-3 py-2 text-sm font-medium text-foreground",
                      ),
                    )
                    .children("Menu"),
                  h.div
                    .class(cx("border-t px-1.5 py-3"))
                    .children(sidebar(h, { manifest, current: page.path })),
                ),
              search !== undefined &&
                searchButton(h, { class: cx("h-9.5 w-36 shrink-0") }),
            ),
            h.article.class(cx("max-w-3xl")).children(
              h.header
                .class(cx("mb-8 border-b pb-6"))
                .children(
                  options.views?.Actions?.(h, page),
                  h.p
                    .class(cx("mb-2 text-sm font-medium text-muted-foreground"))
                    .children(page.group),
                  h.h1
                    .class(
                      cx(
                        "text-3xl font-semibold tracking-tight text-balance text-foreground max-sm:text-2xl",
                      ),
                    )
                    .children(page.title),
                  page.description !== null &&
                    h.p
                      .class(cx("mt-3 text-lg text-muted-foreground"))
                      .children(page.description),
                ),
              h.div
                .attr("data-slot", "docs-body")
                .class(cx("text-base leading-relaxed text-foreground"))
                .children(Article(h, { page, views: options.views })),
              pager(h, { page }),
            ),
          ),
        h.div
          .attr("data-slot", "docs-outline")
          .class(cx("w-52 shrink-0 max-lg:hidden"))
          .children(
            h.div.class(cx("docs-sticky py-8")).children(outline(h, { page })),
          ),
      ),
    options.footer,
    search !== undefined && searchDialog(h, { index: search.index }),
    Announcer(h),
  );
};
