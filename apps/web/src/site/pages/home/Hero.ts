/**
 * The top of the home page: what Durablehooks is in one line, the two
 * ways to start, and the diagram of what it does.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Actions, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";
import { Diagram } from "./Diagram.ts";

/** A word of the headline, filled with its direction's gradient. */
const gradient = "bg-linear-to-r bg-clip-text pb-1 text-transparent";

export const Hero = <M>(h: Html.H<M>, options: { readonly links: Links }) =>
  h.div
    .class(
      cn(
        "hero-glow relative pt-20 pb-12 text-center max-md:pt-14 max-md:pb-11",
      ),
    )
    .children(
      h.div
        .attr("aria-hidden", "true")
        .class(cn("dot-grid pointer-events-none absolute inset-0")),
      Wrap(h, { class: "relative flex flex-col items-center" }).children(
        h.h1
          .class(
            cn(
              "mb-4.5 max-w-2xl text-6xl font-semibold tracking-tighter text-balance max-lg:text-5xl max-sm:text-4xl",
            ),
          )
          .children(
            h.span
              .class(cn(gradient, "from-inbound-from to-inbound-to"))
              .children("Receive"),
            " and ",
            h.span
              .class(cn(gradient, "from-outbound-from to-outbound-to"))
              .children("send"),
            " webhooks, reliably",
          ),
        h.p
          .class(
            cn(
              "mb-6.5 max-w-lg text-lg leading-normal text-balance text-muted-foreground",
            ),
          )
          .children(
            "Open-source webhook infrastructure on Cloudflare, for the webhooks you receive and the ones you send your customers.",
          ),
        Actions(h).children(
          h.a
            .attr("href", options.links.signUp)
            .class(
              buttonVariants({
                size: "lg",
                class: "text-base shadow-spectrum",
              }),
            )
            .children("Start for free"),
          h.a
            .attr("href", options.links.docs)
            .class(
              buttonVariants({
                variant: "outline",
                size: "lg",
                class: "text-base",
              }),
            )
            .children("Read docs"),
        ),
        h.div
          .class(cn("mt-3.5 text-xs text-faint-foreground"))
          .children("Free to start. No credit card required."),
        Diagram(h),
      ),
    );
