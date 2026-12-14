/** A readable prompt remains available without clipboard access or client scripts. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import type { Links } from "../Links.ts";
import { localTask } from "../ToolAgentTask.ts";

export const ToolAgent = <M>(
  h: Html.H<M>,
  links: Links,
  place: "directory" | "inspector" | "example",
) =>
  h.div
    .class(
      cn("rounded-xl border bg-muted/50 p-5", place === "directory" && "mt-6"),
    )
    .children(
      h.div
        .class(cn("flex flex-wrap items-center justify-between gap-4"))
        .children(
          h.div
            .class(cn("max-w-xl space-y-1"))
            .children(
              h.h2
                .class(
                  cn("flex items-center gap-2 font-semibold tracking-tight"),
                )
                .children(
                  Icons.Terminal(h),
                  place === "directory"
                    ? "Testing with a coding agent?"
                    : "Test with your agent",
                ),
              h.p
                .class(cn("text-sm leading-relaxed text-muted-foreground"))
                .children(
                  place === "directory"
                    ? "Give Claude Code or Codex a local test for your webhook handler."
                    : place === "inspector"
                      ? "Test with synthetic events. The prompt leaves out the inbox URL and captured requests."
                      : "Recreate the selected example locally. Your edits, files and secrets stay out of the prompt.",
                ),
            ),
          h.div.class(cn("flex flex-wrap items-center gap-4")).children(
            h.button
              .attrs({ id: "copy-tool-task", hidden: "", type: "button" })
              .class(buttonVariants({ variant: "outline", size: "sm" }))
              .children(
                Icons.Copy(h),
                h.span
                  .attr("aria-live", "polite")
                  .children("Copy agent prompt"),
              ),
            h.a
              .attr("href", links.agentGuide)
              .class(cn("text-sm text-link hover:underline"))
              .children("View agent guide"),
          ),
        ),
      h.details
        .class(cn("mt-3 text-sm"))
        .children(
          h.summary
            .class(cn("cursor-pointer font-medium"))
            .children("Read the prompt"),
          h.pre
            .attr("id", "tool-task")
            .class(
              cn(
                "mt-3 rounded-lg border bg-background p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap",
              ),
            )
            .children(localTask),
        ),
    );
