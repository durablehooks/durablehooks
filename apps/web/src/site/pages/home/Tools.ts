/**
 * "Tools for the way you work": the CLI, the config file and the API, each
 * a card that says what it is for and shows what using it looks like.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Card } from "#ui/card";
import { CodeBlock, syntax } from "#ui/code";
import type { IconName } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { IconBox } from "../../components/IconBox.ts";
import { Band, BandHeading, Lede, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

export const Tools = <M>(h: Html.H<M>, options: { readonly links: Links }) => {
  const { links } = options;
  const string = (text: string) =>
    h.span.class(cn(syntax.string)).children(text);
  const faint = (text: string) =>
    h.span.class(cn(syntax.punctuation)).children(text);
  const output = <C extends View.Input<M, unknown>>(children: C) =>
    h.span.class(cn("text-muted-foreground")).children(children);

  const tool = <C extends View.Input<M, unknown>>(each: {
    readonly icon: IconName;
    readonly title: string;
    readonly body: string;
    readonly more: string;
    readonly href: string;
    readonly code: C;
  }) =>
    Card(h, { class: "flex flex-col overflow-hidden" })
      .key(each.title)
      .children(
        h.div.class(cn("px-4.5 pt-4.5 pb-4")).children(
          IconBox(h, { tone: "tool" }).children(Icon(h, each.icon, 17)),
          h.h3
            .class(cn("mb-1 text-md font-semibold tracking-tight"))
            .children(each.title),
          h.p
            .class(cn("mb-2.5 text-base leading-normal text-muted-foreground"))
            .children(each.body),
          h.a
            .attr("href", each.href)
            .class(
              cn(
                "font-medium text-foreground no-underline underline-offset-4 hover:underline",
              ),
            )
            .children(
              each.more,
              h.span
                .attr("aria-hidden", "true")
                .class(cn("text-faint-foreground"))
                .children(" →"),
            ),
        ),
        CodeBlock(h, { class: "flex-1 border-t bg-muted" }).children(each.code),
      );

  return Band(h, { heading: "tools-heading" }).children(
    Wrap(h).children(
      BandHeading(h, { id: "tools-heading" }).children(
        "Tools for the way you work",
      ),
      Lede(h, { class: "mb-7" }).children(
        "Test locally, keep routing in your repo, send from your code.",
      ),
      h.div.class(cn("grid grid-cols-3 gap-4 max-md:grid-cols-1")).children(
        tool({
          icon: "Terminal",
          title: "CLI",
          body: "Forward live webhooks to localhost.",
          more: "Install the CLI",
          href: links.cli,
          code: [
            faint("$"),
            " dh listen 3000\n",
            output([
              "stripe  invoice.paid  ",
              string("200"),
              "  41 ms\ngithub  push          ",
              string("200"),
              "  18 ms",
            ]),
          ],
        }),
        tool({
          icon: "FileCode",
          title: "Config as code",
          body: "Routing in one TypeScript file, applied from CI.",
          more: "See the config",
          href: links.config,
          // Broken after each source, so the longest line fits the card.
          code: [
            "connections: [\n  { source: ",
            string('"stripe"'),
            ",\n    destination: ",
            string('"api"'),
            " },\n  { source: ",
            string('"github"'),
            ",\n    destination: ",
            string('"deploy"'),
            " },\n]",
          ],
        }),
        tool({
          icon: "Braces",
          title: "API",
          body: "Send an event with one request.",
          more: "API reference",
          href: links.apiReference,
          code: [
            faint("POST"),
            " /api/events\n",
            output([
              '{ "type": ',
              string('"invoice.paid"'),
              ',\n  "customer": ',
              string('"acme"'),
              ',\n  "data": { "amount": ',
              h.span.class(cn(syntax.number)).children("4900"),
              " } }",
            ]),
          ],
        }),
      ),
    ),
  );
};
