/**
 * Something folded away until it is asked for: a `details` element, and
 * the line that opens it, with a chevron that turns when it is open. The
 * browser keeps whether it is open, so no Model holds it and a screen
 * reader hears it as what it is.
 *
 * Two looks: `inline`, a quiet line of small text inside something else
 * ("What its deliveries carry"), and `card`, a card of its own whose head
 * is the line that opens it.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

const variants = {
  inline: "group text-xs",
  card: "group min-w-0 rounded-lg border bg-card text-foreground",
} as const;

export type DisclosureVariant = keyof typeof variants;

export const Disclosure = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly variant?: DisclosureVariant | undefined;
    readonly class?: string | undefined;
  } = {},
) => h.details.class(cn(variants[options.variant ?? "inline"], options.class));

/**
 * The line that opens it, returned for the caller's children, which are
 * drawn before the chevron; in a `card`, the whole head is the line, with
 * the card's padding.
 */
export const DisclosureSummary = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly variant?: DisclosureVariant | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  h.summary
    .class(
      cn(
        "flex cursor-pointer list-none items-center gap-1.5 select-none [&::-webkit-details-marker]:hidden",
        (options.variant ?? "inline") === "inline"
          ? "w-fit text-muted-foreground hover:text-foreground"
          : "gap-3 rounded-lg px-4 py-3 hover:bg-muted group-open:rounded-b-none group-open:border-b",
        options.class,
      ),
    )
    .children(
      // Last in the row whatever the caller adds after it. It turns with
      // its own `details` alone: `group-open` would turn one folded inside
      // another that is open.
      h.span
        .attr("aria-hidden", "true")
        .class(
          cn(
            "order-last shrink-0 text-muted-foreground transition-transform [[open]>summary>&]:rotate-180",
          ),
        )
        .children(Icons.Down(h)),
    );
