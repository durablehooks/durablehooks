/** The local listener and the response from the developer's own app. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { CodeBlock } from "#ui/code";
import { tools } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { Band, BandHeading, Lede } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";
import { ExampleInfo } from "./ExampleInfo.ts";

export const Tools = <M>(h: Html.H<M>, { links }: { readonly links: Links }) =>
  Band(h, {
    id: "local",
    heading: "tools-heading",
    class: cn("border-0"),
  }).children(
    h.div.class(cn("grid items-center gap-10 md:grid-cols-2")).children(
      h.div.children(
        BandHeading(h, { id: "tools-heading" }).children(tools.heading),
        Lede(h, { class: cn("mb-4") }).children(tools.lede),
        h.a
          .attr("href", links.quickstart)
          .class(cn("font-medium hover:underline"))
          .children(tools.tunnel, " →"),
        h.p
          .class(cn("mt-5 text-sm text-muted-foreground"))
          .children(tools.note),
        h.code
          .class(cn("mt-1 mb-3 block text-sm select-all"))
          .children(tools.demo),
        h.a
          .attr("href", links[tools.more.link])
          .class(cn("font-medium hover:underline"))
          .children(tools.more.label),
        h.a
          .attr("href", links.agent)
          .class(cn("ml-4 font-medium hover:underline"))
          .children(tools.agent),
        h.div
          .class(cn("mt-3"))
          .children(
            ExampleInfo(
              h,
              "resources",
              "CLI and agent tools",
              h.div.children(
                h.div
                  .class(cn("mt-3 grid gap-2"))
                  .children(
                    h.p
                      .class(cn("text-muted-foreground"))
                      .children(
                        "After choosing a local handler, start the MCP server with ",
                        h.code.children("dh mcp --dev"),
                        ".",
                      ),
                    h.div
                      .class(cn("flex flex-wrap gap-2 text-xs"))
                      .children(
                        [
                          "trigger_event",
                          "get_delivery",
                          "replay_delivery",
                        ].map((tool) =>
                          h.code
                            .key(tool)
                            .class(
                              cn("rounded-sm border bg-muted/50 px-1.5 py-1"),
                            )
                            .children(tool),
                        ),
                      ),
                    h.a
                      .attr("href", links.agent)
                      .class(cn("w-fit font-medium hover:underline"))
                      .children("Get the agent prompt →"),
                  ),
                h.div
                  .class(
                    cn(
                      "mt-5 flex flex-wrap gap-4 text-sm text-muted-foreground",
                    ),
                  )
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
            ),
          ),
      ),
      h.div
        .class(
          cn(
            "min-w-0 overflow-hidden rounded-xl border bg-foreground text-background shadow-sm",
          ),
        )
        .children(
          h.div
            .class(
              cn(
                "flex items-center gap-2 border-b border-background/20 px-5 py-3 font-mono text-xs",
              ),
            )
            .children(Icon(h, "Terminal", 16), tools.example),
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
            h.strong.children(tools.response),
          ),
        ),
    ),
  );
