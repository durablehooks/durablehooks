/**
 * "Tools for the way you work": the CLI, the config file and the API, each
 * a card that says what it is for and shows what using it looks like.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Card } from "#ui/card";
import { CodeBlock, syntax } from "#ui/code";
import { type CodePart, type ToolCard, tools } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { IconBox } from "../../components/IconBox.ts";
import { Band, BandHeading, Lede, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

export const Tools = <M>(h: Html.H<M>, options: { readonly links: Links }) => {
  const { links } = options;

  /** A code sample's parts, each drawn as its kind is. */
  const code = (parts: ReadonlyArray<CodePart>): View.Input<M> =>
    parts.map((part) => {
      if (typeof part === "string") {
        return part;
      }
      switch (part._) {
        case "string":
          return h.span.class(cn(syntax.string)).children(part.text);
        case "number":
          return h.span.class(cn(syntax.number)).children(part.text);
        case "punctuation":
          return h.span.class(cn(syntax.punctuation)).children(part.text);
        case "output":
          return h.span
            .class(cn("text-muted-foreground"))
            .children(code(part.parts));
      }
    });

  const tool = (each: ToolCard) =>
    Card(h, { class: cn("flex flex-col overflow-hidden") })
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
            .attr("href", links[each.more.link])
            .class(
              cn(
                "font-medium text-foreground no-underline underline-offset-4 hover:underline",
              ),
            )
            .children(
              each.more.label,
              h.span
                .attr("aria-hidden", "true")
                .class(cn("text-faint-foreground"))
                .children(" →"),
            ),
        ),
        CodeBlock(h, { class: cn("flex-1 border-t bg-muted") }).children(
          code(each.code),
        ),
      );

  return Band(h, { heading: "tools-heading" }).children(
    Wrap(h).children(
      BandHeading(h, { id: "tools-heading" }).children(tools.heading),
      Lede(h, { class: cn("mb-7") }).children(tools.lede),
      h.div
        .class(cn("grid grid-cols-3 gap-4 max-md:grid-cols-1"))
        .children(tools.cards.map(tool)),
    ),
  );
};
