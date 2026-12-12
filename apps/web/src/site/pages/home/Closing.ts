/** Native disclosures keep each setup path available with no client runtime. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { closing, setupMethods } from "../../Content.ts";
import { Actions, Band, BandHeading, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

export const Closing = <M>(
  h: Html.H<M>,
  { links }: { readonly links: Links },
) =>
  Band(h, { id: "setup", heading: "close-heading" }).children(
    Wrap(h, { class: cn("max-w-2xl text-center") }).children(
      BandHeading(h, { id: "close-heading" }).children(closing.heading),
      h.div
        .class(
          cn(
            "my-7 divide-y overflow-hidden rounded-xl border text-left shadow-sm",
          ),
        )
        .children(
          setupMethods.map((method) =>
            h.details
              .key(method.title)
              .attrs({
                name: "setup-method",
                open: method === setupMethods[0] ? "" : undefined,
              })
              .children(
                h.summary
                  .class(
                    cn("cursor-pointer px-5 py-4 font-medium hover:bg-muted"),
                  )
                  .children(method.title),
                h.div
                  .class(
                    cn(
                      "px-5 pb-5 text-base leading-relaxed text-muted-foreground",
                    ),
                  )
                  .children(
                    h.ol
                      .class(
                        cn(
                          "mb-4 list-decimal space-y-2 pl-5 marker:font-mono marker:text-sm",
                        ),
                      )
                      .children(
                        method.steps.map((step) =>
                          h.li.key(step).class(cn("pl-1")).children(step),
                        ),
                      ),
                    h.a
                      .attr("href", links[method.link])
                      .class(cn("font-medium text-foreground hover:underline"))
                      .children(method.action, " →"),
                  ),
              ),
          ),
        ),
      Actions(h, { class: cn("justify-center") }).children(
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
