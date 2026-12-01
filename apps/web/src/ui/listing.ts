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
 * is always the start. A list that goes on some other way (a search that
 * stopped at its bounds) says so in `note`, in place of the order, and
 * names its step on (`olderLabel`): one way on, never two.
 */
export const Pager = <M>(
  h: Html.H<M>,
  options: {
    /** The address of the first page, when this is not it. */
    readonly newest: string | null;
    /** The address of the next page, when there is one. */
    readonly older: string | null;
    /** What the older link says, when it is not "Older". */
    readonly olderLabel?: string | undefined;
    /** Said in place of "Newest first". */
    readonly note?: string | undefined;
  },
) => {
  const link = (label: string, href: string | null) =>
    href === null
      ? h.span
          .attr("aria-disabled", "true")
          .class(cn(page, "cursor-not-allowed opacity-50"))
          .children(label)
      : h.a.class(page).attr("href", href).children(label);
  const older = link(options.olderLabel ?? "Older", options.older);
  return CardFooter(h, { class: cn("rounded-none") }).children(
    options.note === undefined
      ? h.span.children("Newest first")
      : h.span.attr("data-slot", "searched").children(options.note),
    h.span.class(cn("flex-1")),
    link("Newest", options.newest),
    options.olderLabel === undefined
      ? older
      : older.attr("data-slot", "search-older"),
  );
};
