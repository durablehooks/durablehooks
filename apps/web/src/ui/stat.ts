/**
 * Figures side by side: a label, the number, and a line that puts the
 * number in context. Four across on a wide screen, two by two on a narrow
 * one.
 */
import type { Html } from "@effect/ui/html";
import type { View } from "@effect/ui";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The frame around a row of `Stat`s. */
export const Stats = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.dl.class(
    cn(
      "grid grid-cols-4 overflow-hidden rounded-lg border bg-border gap-px max-md:grid-cols-2",
      options.class,
    ),
  );

export const Stat = <Msg, C extends View.Input<Msg, unknown> = never>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly label: string;
    readonly href?: string;
    readonly value: string;
    /** What the number is measured against, or what it leaves out. */
    readonly note?: C | undefined;
  },
) =>
  h.div
    .attr("data-slot", "stat")
    .class(
      cn(
        "min-w-0 bg-card px-4 pt-3.5 pb-4",
        options.href && "relative hover:bg-muted",
        options.class,
      ),
    )
    .children(
      h.dt
        .class(cn("text-xs text-muted-foreground"))
        .children(
          options.href
            ? h.a
                .attr("href", options.href)
                .class(cn("no-underline after:absolute after:inset-0"))
                .children(options.label)
            : options.label,
        ),
      h.dd
        .attr("data-slot", "stat-value")
        .class(cn("text-2xl font-semibold tracking-tight"))
        .children(options.value),
      options.note !== undefined &&
        h.dd
          .class(cn("truncate text-xs text-muted-foreground"))
          .children(options.note),
    );
