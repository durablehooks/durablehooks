/**
 * The pricing page, `/pricing`: the Pricing screen of
 * `docs/mockups/marketing.html`, laid out from `plans` in `Content.ts`.
 * Every price and limit there is a placeholder.
 */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { buttonVariants } from "#ui/button";
import { Card } from "#ui/card";
import { type Plan, plans, pricing } from "../Content.ts";
import { Lede, PageHead, PageTitle, Wrap } from "../components/Layout.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Ticks } from "../components/Ticks.ts";
import { Links } from "../Links.ts";

export const PricingPage = Html.component({
  name: "PricingPage",
  props: Schema.Struct({ links: Links }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [
    Head.title("Pricing · Durablehooks"),
    HtmlHead.lang("en"),
    HtmlHead.meta({
      name: "description",
      content: `${pricing.heading}. ${pricing.lede}`,
    }),
  ],
  view: (h) => {
    const { links } = h.props;

    const plan = (each: Plan) =>
      Card(h, {
        class: cn(
          "flex flex-col gap-3.5 p-5.5",
          // The plan most people should take is ruled in ink.
          each.featured && "border-foreground",
        ),
      })
        .key(each.name)
        .attr("data-slot", "plan")
        .children(
          h.h2
            .class(cn("flex items-center gap-2 text-md font-semibold"))
            .children(
              each.name,
              each.tag !== undefined && Badge(h).children(each.tag),
            ),
          h.div.children(
            h.p
              .class(cn("text-3xl font-semibold tracking-tighter"))
              .children(
                each.price,
                each.per !== undefined &&
                  h.span
                    .class(
                      cn(
                        "text-base font-normal tracking-normal text-muted-foreground",
                      ),
                    )
                    .children(each.per),
              ),
            h.p.class(cn("mt-1.5 text-muted-foreground")).children(each.blurb),
          ),
          Ticks(h, { items: each.features, class: cn("flex-1") }),
          h.a
            .attr("href", links[each.action.link])
            .class(
              buttonVariants({
                variant: each.featured ? "default" : "outline",
                size: "lg",
                class: cn("text-base"),
              }),
            )
            .children(each.action.label),
        );

    return SiteFrame(h, {
      links,
      current: "pricing",
      children: Wrap(h).children(
        PageHead(h).children(
          PageTitle(h).children(pricing.heading),
          Lede(h).children(pricing.lede),
        ),
        h.div
          .class(cn("grid grid-cols-3 gap-4 pb-18 max-md:grid-cols-1"))
          .children(plans.map(plan)),
      ),
    });
  },
});
