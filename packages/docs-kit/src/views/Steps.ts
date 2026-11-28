/**
 * Numbered steps. Each `###` heading inside starts a step, and the
 * stylesheet numbers them (`docs-steps` in `styles.css`) down a line on
 * the left. The number is CSS, and carries spoken text, "Step 1:", so a
 * screen reader hears the heading the way a reader sees it.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cx } from "./cx.ts";

export const Steps = <Msg, C extends View.Input<Msg, unknown>>(
  h: Html.H<Msg>,
  options: { readonly children: C; readonly class?: string | undefined },
) =>
  h.div
    .attr("data-slot", "steps")
    .class(cx("docs-steps mt-6 first:mt-0", options.class))
    .children(options.children);
