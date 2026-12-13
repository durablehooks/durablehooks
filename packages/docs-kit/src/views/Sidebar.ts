/**
 * The site's navigation: each group's title and its pages, in reading
 * order, with the page being read marked `aria-current="page"`.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Manifest } from "../Manifest.ts";
import { cx } from "./cx.ts";

export const Sidebar = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly manifest: Manifest;
    /** The address of the page being read. */
    readonly current: string;
    readonly icon?: (path: string) => View.Content<Msg>;
    readonly class?: string | undefined;
  },
) =>
  h.nav
    .attr("aria-label", options.manifest.title)
    .class(cx("flex flex-col gap-6 text-sm", options.class))
    .children(
      options.manifest.navigation.map((group) =>
        h.div.key(group.title).children(
          h.p
            .attr("aria-hidden", "true")
            .class(cx("mb-1.5 px-2.5 text-xs font-medium text-foreground"))
            .children(group.title),
          h.ul
            .attr("aria-label", group.title)
            .class(cx("flex flex-col gap-px"))
            .children(
              group.pages.map((page) => {
                const current = page.path === options.current;
                return h.li.key(page.path).children(
                  h.a
                    .attrs({
                      href: page.path,
                      "aria-current": current ? "page" : undefined,
                    })
                    .class(
                      cx(
                        "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-accent hover:text-foreground",
                        current && "bg-accent font-medium text-foreground",
                      ),
                    )
                    .children(options.icon?.(page.path), page.title),
                );
              }),
            ),
        ),
      ),
    );
