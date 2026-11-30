/**
 * A strip of small cells, one per step of time, oldest first: how
 * something stood in each hour of a day, read at a glance across a table
 * row. A cell is quiet when all was well, marked when something went
 * wrong, and empty when there was nothing to judge.
 *
 * Like the chart, it is a list, not a picture: each cell is an item whose
 * label says what it stands for, so a screen reader reads it cell by cell
 * and a pointer gets the same words as a tooltip.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

const tones = {
  /** All was well: there, and not asking to be looked at. */
  quiet: "bg-success/60",
  /** Something went wrong: the one that stands out. */
  marked: "bg-destructive",
  /** Nothing to judge: an outline only. */
  empty: "border border-input",
} as const;

export type StripTone = keyof typeof tones;

/** The strip. `label` names it for a screen reader: "retry, the last 24 hours". */
export const Strip = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.ol
    .attrs({ "aria-label": options.label, "data-slot": "strip" })
    .class(cn("flex items-center gap-0.5", options.class));

/** One step of the strip. `label` says when it is and how it stood. */
export const StripCell = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly tone: StripTone;
    readonly label: string;
  },
) =>
  h.li
    .attrs({
      title: options.label,
      "aria-label": options.label,
      "data-tone": options.tone,
    })
    .class(
      cn(
        "block h-3.5 w-1.5 shrink-0 cursor-default rounded-[1px]",
        tones[options.tone],
        options.class,
      ),
    );
