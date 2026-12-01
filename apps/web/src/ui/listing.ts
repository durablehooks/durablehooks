/**
 * What the lists share, in the dashboard and the control plane, under one:
 * the row of links that pages through it. The row above one is
 * `#ui/filter-bar`.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { CardFooter } from "#ui/card";

const page = buttonVariants({ variant: "outline", size: "sm" });

/**
 * The foot of a list: what order it is in, and links to its newest page
 * and the next older one. A list is read from the newest back, so "newer"
 * is always the start.
 */
export const Pager = <M>(
  h: Html.H<M>,
  options: {
    /** The address of the first page, when this is not it. */
    readonly newest: string | null;
    /** The address of the next page, when there is one. */
    readonly older: string | null;
  },
) => {
  const link = (label: string, href: string | null) =>
    href === null
      ? h.span
          .attr("aria-disabled", "true")
          .class(cn(page, "cursor-not-allowed opacity-50"))
          .children(label)
      : h.a.class(page).attr("href", href).children(label);
  return CardFooter(h, { class: cn("rounded-none") }).children(
    h.span.children("Newest first"),
    h.span.class(cn("flex-1")),
    link("Newest", options.newest),
    link("Older", options.older),
  );
};
