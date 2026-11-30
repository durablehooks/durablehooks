/**
 * A bar chart of counts over time: one bar a step, each a stack of what
 * went well under what did not, against an axis of round numbers.
 *
 * It is a list, not a picture: each bar is an item whose label says what
 * it stands for, so a screen reader reads the chart bar by bar and a
 * pointer gets the same words as a tooltip.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

const tones = {
  /** The ordinary bar. */
  default: "bg-chart",
  /** What needs attention. It never shrinks to nothing: one failure shows. */
  destructive: "min-h-0.5 bg-destructive",
} as const;

export type ChartTone = keyof typeof tones;

/**
 * The top of the axis for a chart whose tallest bar is `tallest`: a round
 * number at or above it, so the axis reads in steps a person would choose:
 * 4, then 1, 2, 4 or 5 of a power of ten.
 */
export const chartCeiling = (tallest: number): number => {
  if (tallest <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(tallest));
  for (const step of [1, 2, 4, 5, 10]) {
    if (tallest <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
};

/** The height of a part of a bar, for `ChartSegment`: "12.50%". */
export const chartShare = (count: number, ceiling: number): string =>
  `${((count / ceiling) * 100).toFixed(2)}%`;

/** What each colour of bar stands for. It sits at the end of the card's head. */
export const ChartLegend = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn("ml-auto flex gap-3.5 text-xs text-muted-foreground", options.class),
  );

export const ChartLegendItem = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly tone: ChartTone;
    readonly label: string;
  },
) =>
  h.span
    .class(cn("inline-flex items-center gap-1.5", options.class))
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(cn("size-2 rounded-[2px]", tones[options.tone])),
      options.label,
    );

/** The frame of the chart: the axis of counts, the bars, and under them the axis of time. */
export const Chart = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("grid grid-cols-[34px_1fr] gap-x-2", options.class));

/** The counts the bars are measured against, from the top down. For the eye only. */
export const ChartYAxis = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .attr("aria-hidden", "true")
    .class(
      cn(
        "flex h-40 flex-col justify-between text-right text-2xs leading-none text-faint-foreground",
        options.class,
      ),
    );

/** The bars, on a line at the top and one half way up. `label` names the chart. */
export const ChartBars = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.ol
    .attr("aria-label", options.label)
    .class(
      cn(
        "flex h-40 items-end gap-0.5 border-b border-input bg-no-repeat",
        "bg-[linear-gradient(var(--chart-grid),var(--chart-grid)),linear-gradient(var(--chart-grid),var(--chart-grid))]",
        "bg-size-[100%_1px] bg-position-[0_0,0_50%]",
        options.class,
      ),
    );

/** One step. `label` says when it is and what it counts, for a reader and as a tooltip. */
export const ChartBar = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.li
    .attrs({ title: options.label, "aria-label": options.label })
    .class(
      cn(
        "group/bar flex h-full min-w-0 flex-1 cursor-default flex-col justify-end gap-0.5",
        options.class,
      ),
    );

/** A part of a bar, `share` of the chart's height tall: "12.50%". The first is the top. */
export const ChartSegment = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly tone: ChartTone;
    readonly share: string;
  },
) =>
  h.i
    .class(
      cn(
        "block first:rounded-t-xs",
        // Lit at once, with no transition: the pointer crosses many bars, and a filter repaints as it eases.
        "group-hover/bar:brightness-[0.82] dark:group-hover/bar:brightness-[1.35]",
        tones[options.tone],
        options.class,
      ),
    )
    .style({ height: options.share });

/** The times along the bottom, spread from the first bar to the last. For the eye only. */
export const ChartXAxis = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .attr("aria-hidden", "true")
    .class(
      cn(
        "col-start-2 flex justify-between pt-1.5 text-2xs text-faint-foreground",
        options.class,
      ),
    );
