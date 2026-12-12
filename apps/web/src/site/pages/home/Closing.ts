/** The next step from a local handler to managed delivery. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { closing } from "../../Content.ts";
import { Actions, Band, BandHeading, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

export const Closing = <M>(
  h: Html.H<M>,
  { links }: { readonly links: Links },
) =>
  Band(h, { id: "setup", heading: "close-heading" }).children(
    Wrap(h, { class: cn("max-w-2xl text-center") }).children(
      BandHeading(h, { id: "close-heading" }).children(closing.heading),
      Actions(h, { class: cn("mt-6 justify-center") }).children(
        h.a
          .attr("href", links[closing.start.link])
          .class(buttonVariants({ size: "lg" }))
          .children(closing.start.label),
        h.a
          .attr("href", links[closing.pricing.link])
          .class(buttonVariants({ size: "lg", variant: "outline" }))
          .children(closing.pricing.label),
      ),
      h.p
        .class(cn("mt-3 text-sm text-muted-foreground"))
        .children(closing.note),
    ),
  );
