/**
 * Checks made in order, each passed or not, with what it found: the steps
 * of a signature check. Unlike `steps.ts`, which is what a person is to
 * do, this is what was done to something, and how each went.
 *
 * Each check has a mark (a tick on green, a cross on red) and says so in
 * words a screen reader hears, since the mark alone is a picture. A check
 * that compares figures (two times, how far apart, what is allowed) lists
 * them under its line with `ChecklistFacts`.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The list, named for a screen reader by `label`. */
export const Checklist = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.ol
    .attr("aria-label", options.label)
    .class(cn("flex flex-col", options.class));

/**
 * One check: its mark, and a column for its title and what it found. A
 * rule joins each mark to the next.
 */
export const ChecklistItem = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly passed: boolean },
) =>
  h.li
    .attr("data-passed", options.passed ? "true" : "false")
    .class(
      cn(
        "relative grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 pb-3.5 last:pb-0",
        "before:absolute before:top-6 before:bottom-1 before:left-2.5 before:w-px before:bg-border last:before:hidden",
        options.class,
      ),
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          cn(
            "mt-px grid size-5 place-items-center rounded-full",
            options.passed
              ? "bg-success/10 text-success"
              : "bg-destructive/10 text-destructive",
          ),
        )
        .children(options.passed ? Icons.Check(h, 11) : Icons.Cross(h, 11)),
    );

/** What was checked, and in words whether it passed. */
export const ChecklistTitle = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly title: string;
    readonly passed: boolean;
  },
) =>
  h.div
    .class(cn("col-start-2 flex min-h-5 items-center gap-2", options.class))
    .children(
      h.span.class(cn("text-sm font-medium")).children(options.title),
      h.span
        .class(cn("sr-only"))
        .children(options.passed ? " (passed)" : " (failed)"),
    );

/** What the check found, under its title. */
export const ChecklistDetail = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption = {},
) => h.p.class(cn("col-start-2 mt-0.5 text-muted-foreground", options.class));

/** Figures the check compared, as names and values in a row. */
export const ChecklistFacts = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly facts: ReadonlyArray<{
      readonly label: string;
      readonly value: string;
    }>;
  },
) =>
  h.dl
    .class(
      cn(
        "col-start-2 mt-2 grid grid-cols-4 gap-px overflow-hidden rounded-md border bg-border text-xs max-sm:grid-cols-2",
        options.class,
      ),
    )
    .children(
      options.facts.map((fact) =>
        h.div
          .key(fact.label)
          .class(cn("min-w-0 bg-card px-2.5 py-1.5"))
          .children(
            h.dt
              .class(cn("text-2xs text-muted-foreground"))
              .children(fact.label),
            h.dd
              .class(cn("truncate font-mono"))
              .attr("title", fact.value)
              .children(fact.value),
          ),
      ),
    );
