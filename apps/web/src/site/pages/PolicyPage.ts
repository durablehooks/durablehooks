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
    policy: Schema.Literals([
      "privacy",
      "terms",
      "status",
      "security",
      "reliability",
      "support",
      "changelog",
    ]),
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
        h.article
          .class(
            cn(
              "mx-auto pb-20",
              policy === "changelog" || policy === "status"
                ? "max-w-4xl"
                : "max-w-2xl",
            ),
          )
          .children(
            PageHead(h).children(
              Kicker(h).children(
                policy === "status"
                  ? "Live checks · Unknown"
                  : policy === "privacy" || policy === "terms"
                    ? "Updated 13 December 2026"
                    : "Durablehooks",
              ),
              PageTitle(h).children(heading),
              Lede(h).children(description),
            ),
            policy === "status" &&
              h.p
                .class(
                  cn("mb-6 rounded-xl border bg-muted p-5 text-lg font-medium"),
                )
                .children("Awaiting service checks"),
            sections.map(([title, ...paragraphs]) =>
              policy === "changelog"
                ? h.section
                    .key(title)
                    .class(cn("grid gap-4 border-t py-10 md:grid-cols-3"))
                    .children(
                      h.p
                        .class(cn("text-sm text-muted-foreground"))
                        .children(title.split(" · ")[0]),
                      h.div.class(cn("space-y-4 md:col-span-2")).children(
                        h.h2
                          .class(cn("text-2xl font-semibold tracking-tight"))
                          .children(title.split(" · ")[1] ?? title),
                        paragraphs.map((text) =>
                          h.p
                            .key(text)
                            .class(cn("leading-relaxed text-muted-foreground"))
                            .children(text),
                        ),
                        h.a
                          .attr(
                            "href",
                            title.endsWith("Outgoing webhooks")
                              ? links.sending
                              : links.start,
                          )
                          .class(
                            cn(
                              "block rounded-lg border bg-muted p-5 font-medium text-link hover:underline",
                            ),
                          )
                          .children(
                            title.endsWith("Outgoing webhooks")
                              ? "Send a signed webhook →"
                              : "Get a test URL →",
                          ),
                      ),
                    )
                : h.section
                    .key(title)
                    .class(
                      cn(
                        "mb-8 space-y-3",
                        policy === "status" && "rounded-xl border p-6",
                      ),
                    )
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
            policy === "status" &&
              h.a
                .attr(
                  "href",
                  "mailto:hello@durablehooks.com?subject=Service%20incident",
                )
                .class(cn("mb-6 inline-block underline"))
                .children("Report an incident"),
            (policy === "security" || policy === "support") &&
              h.a
                .attr(
                  "href",
                  "https://github.com/durablehooks/durablehooks/security/advisories/new",
                )
                .class(cn("underline"))
                .children("Report a vulnerability privately"),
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
