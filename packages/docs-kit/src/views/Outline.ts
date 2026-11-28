/**
 * "On this page": the page's second- and third-level headings, each a link
 * to its section. It shows only when a page has at least two, since one
 * heading is no outline. The docs script marks the entry being read with
 * `aria-current="location"`, and `docs-outline-link` (in `styles.css`)
 * draws it.
 */
import type { Html } from "@effect/ui/html";
import type { Page } from "../Manifest.ts";
import { cx } from "./cx.ts";

export const Outline = <Msg>(
  h: Html.H<Msg>,
  options: { readonly page: Page; readonly class?: string | undefined },
) => {
  const { outline } = options.page;
  if (outline.length < 2) {
    return undefined;
  }
  return h.nav
    .attrs({ "aria-labelledby": "docs-outline", "data-docs-outline": "" })
    .class(cx("text-sm", options.class))
    .children(
      h.p
        .attr("id", "docs-outline")
        .class(cx("mb-2 text-xs font-medium text-foreground"))
        .children("On this page"),
      h.ul.class(cx("flex flex-col gap-0.5 border-l")).children(
        outline.map((entry) =>
          h.li.key(entry.id).children(
            h.a
              .attr("href", `#${entry.id}`)
              .class(
                cx(
                  "docs-outline-link -ml-px block border-l border-transparent py-1 text-muted-foreground no-underline transition-colors hover:border-foreground hover:text-foreground",
                  entry.level === 2 ? "pl-3" : "pl-6",
                ),
              )
              .children(entry.text),
          ),
        ),
      ),
    );
};
