/**
 * The way on at the foot of a page: the page before it and the page after
 * it in the navigation, each with the word that says which.
 */
import type { Html } from "@effect/ui/html";
import type { Page, PageLink } from "../Manifest.ts";
import { cx } from "./cx.ts";

export const Pager = <Msg>(
  h: Html.H<Msg>,
  options: { readonly page: Page; readonly class?: string | undefined },
) => {
  const { previous, next } = options.page;
  if (previous === null && next === null) {
    return undefined;
  }
  const link = (to: PageLink, label: string, end: boolean) =>
    h.a
      .attr("href", to.path)
      .class(
        cx(
          "flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg border px-4 py-3 no-underline transition-colors hover:bg-accent",
          end && "items-end text-right",
        ),
      )
      .children(
        h.span.class(cx("text-xs text-muted-foreground")).children(label),
        h.span
          .class(cx("truncate font-medium text-foreground"))
          .children(to.title),
      );
  return h.nav
    .attr("aria-label", "Previous and next page")
    .class(cx("mt-14 flex gap-3 border-t pt-6 max-sm:flex-col", options.class))
    .children(
      previous === null
        ? h.span.class(cx("flex-1 max-sm:hidden"))
        : link(previous, "Previous", false),
      next === null
        ? h.span.class(cx("flex-1 max-sm:hidden"))
        : link(next, "Next", true),
    );
};
