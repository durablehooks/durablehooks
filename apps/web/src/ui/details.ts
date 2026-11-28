/**
 * What is so about one thing, a name and a value to a row, in the text
 * face: an environment's address, its identifier, the day it was made.
 * A value may be followed by a button that copies it.
 *
 * `Facts` in `list.ts` is the same idea across a screen; this is it down
 * one.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The bordered list. Its children are `Detail`s. */
export const Details = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.dl.class(cn("rounded-lg border bg-card", options.class));

/**
 * One row. The value is kept on one line and cut with an ellipsis; what
 * comes after it (`after`) keeps its size.
 */
export const Detail = <
  Msg,
  V extends View.Input<Msg, unknown>,
  // Left out, there is nothing after the value, and nothing it requires.
  A extends View.Input<Msg, unknown> = never,
>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly label: string;
    readonly value: V;
    /** The whole value, for a pointer that rests on a cut one. */
    readonly title?: string | undefined;
    readonly after?: A | undefined;
  },
) =>
  h.div
    .class(
      cn(
        "grid grid-cols-[170px_minmax(0,1fr)] gap-3 border-b px-4 py-2.5 last:border-b-0",
        "max-sm:grid-cols-1 max-sm:gap-0.5",
        options.class,
      ),
    )
    .children(
      h.dt.class(cn("text-muted-foreground")).children(options.label),
      h.dd
        .class(cn("flex min-w-0 items-center gap-1.5"))
        .children(
          h.span
            .attr("title", options.title)
            .class(cn("truncate"))
            .children(options.value),
          options.after,
        ),
    );
