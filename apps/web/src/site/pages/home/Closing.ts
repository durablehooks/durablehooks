/**
 * The last band of the home page: one more invitation to start, on a
 * banner of both directions' colours.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Actions, Band, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

export const Closing = <M>(h: Html.H<M>, options: { readonly links: Links }) =>
  Band(h, { heading: "close-heading" }).children(
    Wrap(h).children(
      h.div
        .class(
          cn(
            "spectrum-wide flex flex-wrap items-center justify-between gap-x-8 gap-y-5 rounded-2xl px-10 py-9 max-sm:px-6 max-sm:py-7",
          ),
        )
        .children(
          h.div.children(
            h.h2
              .attr("id", "close-heading")
              .class(
                cn(
                  "mb-1.5 text-3xl font-semibold tracking-tight text-balance text-spectrum-foreground max-md:text-2xl",
                ),
              )
              .children("Get your first webhook through in minutes"),
            h.p
              .class(cn("text-md text-spectrum-foreground/90"))
              .children("Free to start. No credit card required."),
          ),
          Actions(h).children(
            h.a
              .attr("href", options.links.signUp)
              .class(
                buttonVariants({
                  size: "lg",
                  class:
                    "bg-spectrum-foreground text-base text-spectrum-contrast hover:bg-spectrum-foreground/90",
                }),
              )
              .children("Start for free"),
            h.a
              .attr("href", options.links.pricing)
              .class(
                buttonVariants({
                  variant: "outline",
                  size: "lg",
                  class:
                    "border-spectrum-foreground/45 bg-spectrum-foreground/15 text-base text-spectrum-foreground shadow-none hover:bg-spectrum-foreground/25 hover:text-spectrum-foreground",
                }),
              )
              .children("View pricing"),
          ),
        ),
    ),
  );
