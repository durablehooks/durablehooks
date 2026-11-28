/**
 * A short list of what is included, each line with the green dot that
 * means delivered everywhere else: under a card's pitch, and down a plan.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Dot } from "#ui/status";

export const Ticks = <M>(
  h: Html.H<M>,
  options: {
    readonly items: ReadonlyArray<string>;
    readonly class?: string | undefined;
  },
) =>
  h.ul
    .class(
      cn("grid content-start gap-2 border-t pt-3.5 text-base", options.class),
    )
    .children(
      options.items.map((item) =>
        h.li
          .key(item)
          .class(cn("flex items-baseline gap-2"))
          .children(
            Dot(h, { tone: "success", class: cn("relative -top-px") }),
            item,
          ),
      ),
    );
