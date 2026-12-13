/**
 * The pricing page, `/pricing`: the Pricing screen of
 * `docs/mockups/marketing.html`, laid out from `plans` in `Content.ts`.
 */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Card } from "#ui/card";
import { type Plan, plans, pricing, pricingHead } from "../Content.ts";
import { Lede, PageHead, PageTitle, Wrap } from "../components/Layout.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Ticks } from "../components/Ticks.ts";
import { Links } from "../Links.ts";

export const PricingPage = Html.component({
  name: "PricingPage",
  props: Schema.Struct({
    links: Links,
    billing: Schema.optionalKey(Schema.Boolean),
    signUpOpen: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [
    Head.title(pricingHead.title),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "description", content: pricingHead.description }),
  ],
  view: (h) => {
    const { links, billing, signUpOpen } = h.props;

    const plan = (each: Plan) =>
      Card(h, {
        class: cn(
          "flex flex-col gap-3.5 p-5.5",
          each.featured && "border-link shadow-sm",
        ),
      })
        .key(each.name)
        .attr("data-slot", "plan")
        .children(
          h.h2
            .class(cn("flex items-center gap-2 text-md font-semibold"))
            .children(each.name),
          h.div.children(
            h.p
              .class(cn("text-3xl font-semibold tracking-tighter"))
              .children(
                each.price,
                h.span
                  .class(
                    cn(
                      "text-base font-normal tracking-normal text-muted-foreground",
                    ),
                  )
                  .children(" / month"),
              ),
            h.p.class(cn("mt-1.5 text-muted-foreground")).children(each.blurb),
          ),
          h.a
            .attr(
              "href",
              billing
                ? signUpOpen
                  ? links.signUp
                  : links.dashboard
                : links.plansAndUsage,
            )
            .class(
              buttonVariants({
                variant: each.featured ? "default" : "outline",
              }),
            )
            .children(
              billing
                ? signUpOpen
                  ? each.name === "Free"
                    ? "Start free"
                    : "Create an account"
                  : "Open dashboard"
                : "View limits",
              " · ",
              each.name,
            ),
          Ticks(h, { items: each.features, class: cn("flex-1") }),
        );

    return SiteFrame(h, {
      links,
      current: "pricing",
      signUpOpen,
      children: Wrap(h).children(
        PageHead(h).children(
          PageTitle(h).children(pricing.heading),
          Lede(h).children(pricing.lede),
          h.p
            .class(cn("mt-3 text-sm text-muted-foreground"))
            .children("Prices are in USD before tax."),
          h.p
            .class(cn("mt-3 text-sm font-medium"))
            .children(billing ? pricing.live : pricing.preview),
        ),
        h.div
          .class(cn("grid grid-cols-3 gap-4 max-md:grid-cols-1"))
          .children(plans.map(plan)),
        h.section.class(cn("mt-12 space-y-5")).children(
          h.h2
            .class(cn("text-2xl font-semibold tracking-tight"))
            .children("Compare plans"),
          h.div.class(cn("overflow-x-auto rounded-xl border")).children(
            h.table.class(cn("w-full text-left text-sm")).children(
              h.thead.class(cn("bg-muted")).children(
                h.tr.children(
                  h.th.class(cn("p-4")).children("Monthly limits"),
                  plans.map((plan) =>
                    h.th.key(plan.name).class(cn("p-4")).children(plan.name),
                  ),
                ),
              ),
              h.tbody.children(
                [
                  "Deliveries",
                  "Overage",
                  "History",
                  "Environments",
                  "Members",
                  "Retries",
                ].map((label, index) =>
                  h.tr
                    .key(label)
                    .class(cn("border-t"))
                    .children(
                      h.th.class(cn("p-4 font-medium")).children(label),
                      plans.map((plan) =>
                        h.td
                          .key(plan.name)
                          .class(cn("min-w-40 p-4"))
                          .children(plan.features[index]),
                      ),
                    ),
                ),
              ),
            ),
          ),
          h.h2
            .class(cn("pt-6 text-2xl font-semibold tracking-tight"))
            .children("Billing questions"),
          [
            [
              "Can I test locally for free?",
              "Yes. Run npx durablehooks@latest demo without an account.",
            ],
            [
              "Do retries count again?",
              "Automatic retries and replays of an existing delivery are free.",
            ],
            [
              "When does a plan change take effect?",
              "Upgrades take effect immediately with a prorated charge. Downgrades take effect at renewal.",
            ],
          ].map(([question, answer]) =>
            h.details
              .key(question ?? "")
              .class(cn("border-b pb-5"))
              .children(
                h.summary
                  .class(cn("cursor-pointer font-medium"))
                  .children(question),
                h.p.class(cn("mt-2 text-muted-foreground")).children(answer),
              ),
          ),
        ),
        h.div
          .class(
            cn(
              "flex items-start justify-between gap-6 pb-18 pt-8 max-md:flex-col",
            ),
          )
          .children(
            h.div
              .class(cn("max-w-xl space-y-2"))
              .children(
                h.h2
                  .class(cn("text-md font-semibold"))
                  .children("What counts as a delivery?"),
                h.p
                  .class(cn("text-muted-foreground"))
                  .children(
                    "One webhook of up to 64 KiB sent to three destinations counts as three deliveries. Retries and test events are free. On paid plans, we bill extra deliveries individually.",
                  ),
                h.a
                  .attr("href", links.plansAndUsage)
                  .class(cn("inline-block underline underline-offset-4"))
                  .children("How plans and usage work"),
              ),
            h.div.class(cn("flex flex-wrap gap-3")).children(
              h.a
                .attr("href", links.localDocs)
                .class(buttonVariants({ size: "lg" }))
                .children("Try it locally"),
              billing &&
                h.a
                  .attr("href", links.dashboard)
                  .class(buttonVariants({ variant: "outline", size: "lg" }))
                  .children("Open dashboard"),
            ),
          ),
      ),
    });
  },
});
