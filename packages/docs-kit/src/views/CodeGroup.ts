/**
 * Code blocks that say one thing several ways, such as one install for each
 * package manager, in one frame. Each block keeps its title as its head.
 *
 * Without a script, every block is shown, one under the other, and that is
 * what a reader without one gets. Tabs that show one at a time need a
 * script and come with one.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cx } from "./cx.ts";

export const CodeGroup = <Msg, C extends View.Input<Msg, unknown>>(
  h: Html.H<Msg>,
  options: { readonly children: C; readonly class?: string | undefined },
) =>
  h.div
    .attr("data-slot", "code-group")
    .class(
      cx(
        // The blocks inside lose their own frames and share this one.
        "mt-5 overflow-hidden rounded-lg border bg-muted first:mt-0",
        "*:mt-0 *:rounded-none *:border-0 *:not-first:border-t",
        options.class,
      ),
    )
    .children(options.children);
