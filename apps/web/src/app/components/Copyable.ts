/**
 * Text to copy as it is, in a frame of its own: a command, or a file with
 * its name above it. The button beside it copies exactly what is shown.
 * Every command the dashboard prints is drawn with it, so each reads the
 * same and each can be taken whole into a terminal.
 *
 * `data-slot` names it for a test: `command`, or `file` when it has a
 * name.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { CodeBlock } from "#ui/code";
import { CopyButton } from "./CopyButton.ts";

export const Copyable = <M>(
  h: Html.H<M>,
  options: {
    /** The copy button's key, unique among its parent's. */
    readonly key: string;
    readonly text: string;
    /** What is copied, for a screen reader. */
    readonly label: string;
    /** A file's name, shown above its text. */
    readonly name?: string | undefined;
    readonly class?: string | undefined;
  },
) =>
  h.div
    .attr("data-slot", options.name === undefined ? "command" : "file")
    .class(cn("mt-2 overflow-hidden rounded-md border bg-muted", options.class))
    .children(
      options.name !== undefined &&
        h.div
          .class(
            cn("border-b px-3 py-1.5 font-mono text-2xs text-muted-foreground"),
          )
          .children(options.name),
      h.div.class(cn("flex items-start gap-2 pr-2")).children(
        // It wraps anywhere rather than scroll out of a narrow column: a
        // person reads a command whole before running it. A line wrapped
        // keeps its indent, so a file still reads as it is.
        CodeBlock(h, {
          class: cn(
            "min-w-0 flex-1 px-3 py-2 whitespace-pre-wrap wrap-anywhere",
          ),
        }).children(options.text),
        h.span.class(cn("pt-2")).children(
          CopyButton(h, {
            key: options.key,
            props: { text: options.text, label: options.label },
          }),
        ),
      ),
    );
