/**
 * Facts about one thing, as names and values: a row of them across the
 * top of a detail screen, or a table of them down a card.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** A row of facts, each in its own cell, wrapping when there is no room. */
export const Facts = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.dl.class(
    cn(
      "mb-4 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] rounded-lg border bg-card",
      options.class,
    ),
  );

export const Fact = <Msg, C extends View.Input<Msg, unknown>>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string; readonly value: C },
) =>
  h.div
    .class(cn("min-w-0 px-4 py-3", options.class))
    .children(
      h.dt
        .class(cn("mb-0.5 text-xs text-muted-foreground"))
        .children(options.label),
      h.dd.class(cn("truncate")).children(options.value),
    );

/**
 * Names and values down a card, set as a machine wrote them: a request's
 * headers. Each cut to one line, unless `wrap`, where every word must be
 * read (an attempt's headers, a signature described in a sentence): a rule
 * on the cells from here outranks a class a cell is given, so wrapping is
 * this list's to decide.
 */
export const KeyValues = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly wrap?: boolean } = {},
) =>
  h.dl.class(
    cn(
      "grid grid-cols-[minmax(120px,34%)_1fr] font-mono text-xs",
      options.wrap ? "*:min-w-0 *:wrap-break-word" : "*:truncate",
      "*:border-b *:px-4 *:py-1.5 [&>*:nth-last-child(-n+2)]:border-b-0",
      options.class,
    ),
  );

export const Key = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.dt.class(cn("text-muted-foreground", options.class));

export const Value = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.dd.class(cn(options.class));
