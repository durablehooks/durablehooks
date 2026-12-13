/** Both hosted-service policies share a readable column and stable links from signup. */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import {
  Kicker,
  Lede,
  PageHead,
  PageTitle,
  Wrap,
} from "../components/Layout.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { policies } from "../Content.ts";
import { Links } from "../Links.ts";

export const PolicyPage = Html.component({
  name: "PolicyPage",
  props: Schema.Struct({
    links: Links,
    signUpOpen: Schema.Boolean,
    policy: Schema.Literals(["privacy", "terms"]),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props: { policy } }) => [
    Head.title(policies[policy].title),
    HtmlHead.lang("en"),
    HtmlHead.meta({
      name: "description",
      content: policies[policy].description,
    }),
  ],
  view: (h) => {
    const { links, signUpOpen, policy } = h.props;
    const { heading, description, sections } = policies[policy];
    return SiteFrame(h, {
      links,
      signUpOpen,
      children: Wrap(h).children(
        h.article.class(cn("mx-auto max-w-2xl pb-20")).children(
          PageHead(h).children(
            Kicker(h).children("Updated 13 December 2026"),
            PageTitle(h).children(heading),
            Lede(h).children(description),
          ),
          sections.map(([title, ...paragraphs]) =>
            h.section
              .key(title)
              .class(cn("mb-8 space-y-3"))
              .children(
                h.h2
                  .class(cn("text-xl font-semibold tracking-tight"))
                  .children(title),
                paragraphs.map((paragraph) =>
                  h.p
                    .key(paragraph)
                    .class(cn("leading-relaxed text-muted-foreground"))
                    .children(paragraph),
                ),
              ),
          ),
          policy === "privacy" && h.div.attr("id", "analytics-choice"),
          h.p
            .class(cn("border-t pt-5 text-sm leading-relaxed"))
            .children(
              "Questions or requests? Email ",
              h.a
                .attr("href", "mailto:hello@durablehooks.com")
                .class(cn("underline"))
                .children("hello@durablehooks.com"),
              ". See ",
              h.a
                .attr("href", links.plansAndUsage)
                .class(cn("underline"))
                .children("plans and usage"),
              " for details on limits and retention.",
            ),
        ),
      ),
    });
  },
});
