/**
 * Things to do in order: a numbered list, each step with a title and what
 * it needs underneath. A step that is done is its title and a check where
 * its number was, nothing more: what it needed is behind the person, and
 * what it made is on the screen already. The check says "Done" only to a
 * screen reader, since the check alone is a picture.
 *
 * Once every step is done the steps have nothing left to say: a screen
 * draws none of them (`allDone`). A screen that keeps them (a guide whose
 * steps tick as they happen) gives a done step one line of what it came to
 * and at most one quiet action (`StepResult`), and marks a step not yet
 * reached `upcoming`: its number and title faint.
 *
 * The list is an `ol`, so its order is the document's, and each step a
 * `li`. Put an undone step's words and anything to copy inside `StepBody`.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The list, named for a screen reader by `label`. */
export const Steps = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.ol
    .attr("aria-label", options.label)
    .class(cn("flex flex-col", options.class));

/**
 * One step: its mark (the number, or a check once `done`), and a column
 * for its title and body. A rule joins each mark to the next.
 */
export const Step = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly number: number;
    readonly done?: boolean | undefined;
    /** Not reached yet: its number and title faint. */
    readonly upcoming?: boolean | undefined;
  },
) =>
  h.li
    .attr("data-done", options.done === true ? "true" : "false")
    .attr("data-upcoming", options.upcoming === true ? "true" : undefined)
    .class(
      cn(
        "group relative grid grid-cols-[24px_minmax(0,1fr)] gap-x-3 pb-5 last:pb-0",
        // The rule from this mark down to the next.
        "before:absolute before:top-7 before:bottom-1 before:left-3 before:w-px before:bg-border last:before:hidden",
        options.class,
      ),
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          cn(
            "grid size-6 place-items-center rounded-full border text-xs font-medium",
            options.done === true
              ? "border-success bg-success text-background"
              : options.upcoming === true
                ? "bg-card text-faint-foreground"
                : "bg-card text-muted-foreground",
          ),
        )
        .children(
          options.done === true ? Icons.Check(h, 12) : String(options.number),
        ),
    );

/** A step's title, and "Done" for a screen reader once the step is done. */
export const StepTitle = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly title: string;
    readonly done?: boolean | undefined;
    readonly upcoming?: boolean | undefined;
  },
) =>
  h.h3
    .class(
      cn(
        "flex min-h-6 items-center gap-2 text-sm font-medium",
        options.upcoming === true && "text-muted-foreground",
        options.class,
      ),
    )
    .children(
      options.title,
      options.done === true && h.span.class(cn("sr-only")).children(" Done"),
    );

/** Whether every step is done, when a screen draws none of them. */
export const allDone = (
  steps: ReadonlyArray<{ readonly done: boolean }>,
): boolean => steps.every((step) => step.done);

/** What a step says and what it gives to copy, under its title. */
export const StepBody = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("col-start-2 min-w-0", options.class));

/**
 * What a done step came to, in one line under its title, and at most one
 * quiet action at its end: what it made, and the way to do it again.
 */
export const StepResult = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground",
      options.class,
    ),
  );
