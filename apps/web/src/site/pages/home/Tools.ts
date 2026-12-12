/** The local listener and the response from the developer's own app. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { CodeBlock } from "#ui/code";
import { tools } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { Band, BandHeading, Lede, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

export const Tools = <M>(h: Html.H<M>, { links }: { readonly links: Links }) =>
  Band(h, { id: "local", heading: "tools-heading" }).children(
    Wrap(h, { class: cn("grid items-center gap-10 md:grid-cols-2") }).children(
      h.div.children(
        BandHeading(h, { id: "tools-heading" }).children(tools.heading),
        Lede(h, { class: cn("mb-4") }).children(tools.lede),
        h.a
          .attr("href", links[tools.more.link])
          .class(cn("font-medium hover:underline"))
          .children(tools.more.label, " →"),
        h.div
          .class(cn("mt-5 flex flex-wrap gap-4 text-sm text-muted-foreground"))
          .children(
            tools.resources.map((item) =>
              h.a
                .key(item.link)
                .attr("href", links[item.link])
                .class(cn("hover:underline"))
                .children(item.label),
            ),
          ),
      ),
      h.div
        .class(
          cn(
            "min-w-0 overflow-hidden rounded-2xl border bg-foreground text-background shadow-sm",
          ),
        )
        .children(
          h.div
            .class(
              cn(
                "flex items-center gap-2 border-b border-background/20 px-5 py-3 font-mono text-xs",
              ),
            )
            .children(Icon(h, "Terminal", 16), "localhost:3000"),
          CodeBlock(h, {
            class: cn(
              "p-6 text-sm leading-loose whitespace-pre-wrap break-words max-sm:p-4 max-sm:text-xs",
            ),
          }).children(
            tools.command,
            "\n",
            tools.event,
            "\n",
            h.span.class(cn("text-background/70")).children(tools.first),
            "\n\n",
            tools.replay,
            "\n",
            h.span.class(cn("text-background/70")).children(tools.first),
            "\n",
            h.strong.children(tools.response),
          ),
        ),
    ),
  );
