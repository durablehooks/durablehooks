/** The next step from a local handler to managed delivery. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { quickstartTrigger } from "../../components/Quickstart.ts";
import { buttonVariants } from "#ui/button";
import { closing } from "../../Content.ts";
import { Actions, Band, BandHeading, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

export const Closing = <M>(
  h: Html.H<M>,
  { links }: { readonly links: Links },
) =>
  Band(h, {
    id: "setup",
    heading: "close-heading",
    class: cn("py-10 max-md:py-7"),
  }).children(
    Wrap(h, {
      class: cn(
        "suite-width flex flex-wrap items-center justify-between gap-5",
      ),
    }).children(
      h.div.children(
        BandHeading(h, { id: "close-heading", class: cn("mb-1") }).children(
          closing.heading,
        ),
        h.p.class(cn("text-sm text-muted-foreground")).children(closing.note),
      ),
      Actions(h).children(
        h.button
          .attrs(quickstartTrigger)
          .class(buttonVariants({ size: "lg" }))
          .children(closing.start),
        h.a
          .attr("href", links[closing.pricing.link])
          .class(buttonVariants({ size: "lg", variant: "outline" }))
          .children(closing.pricing.label),
      ),
    ),
  );
