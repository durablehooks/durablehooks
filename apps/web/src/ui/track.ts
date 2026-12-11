/**
 * Rows on one time axis, as a network panel draws them: a name on the
 * left, and on the right a track where bars, dots, marks and labels sit at
 * places along the axis, with breaks for time that is folded. Every row of
 * a `TrackRows` shares the axis, so what happened at the same time lines
 * up down the rows.
 *
 * Presentational only: where each thing goes is given, as CSS lengths (a
 * computed `left` and `width`, set as those properties alone), and what it
 * means is the caller's. The rows are a list, so a screen reader reads row
 * by row, and what is drawn on a track is drawn beside words, never
 * instead of them: a bar is a button the caller names.
 *
 * When the rows are wider than their card they scroll, opened at their
 * end, where the latest is (the scroller runs from the right), with the
 * names held in place.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

interface ClassOption {
  readonly class?: string | undefined;
}

/** Where something sits on a track: `left`, and for a bar its `width`. */
interface At {
  readonly left: string;
}

/**
 * What scrolls when the rows are wider than the card, opened at its end.
 * A row-reverse box starts scrolled to its right edge.
 */
export const TrackScroller = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("flex flex-row-reverse overflow-x-auto", options.class));

/** The rows, as a list, never narrower than `minWidth` pixels. */
export const TrackRows = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly minWidth: number },
) =>
  h.ol
    .class(cn("w-full shrink-0", options.class))
    .style({ minWidth: `${Math.ceil(options.minWidth)}px` });

/**
 * How wide the names are, and how much room is kept after the axis for the
 * words written after its last moment: `TrackRows`'s `minWidth` adds them.
 */
export const trackNameWidth = 200;
export const trackPadding = 12 + 192;

/** One row: its name and its track. `chosen` lights it. */
export const TrackRow = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly chosen?: boolean | undefined } = {},
) =>
  h.li
    .attr("data-chosen", options.chosen === true ? "true" : "false")
    .class(
      cn(
        "group/row grid grid-cols-[200px_minmax(0,1fr)] border-t",
        options.class,
      ),
    );

/**
 * A row that heads what follows, across both columns, its `words` held in
 * place while the rows scroll.
 */
export const TrackHeading = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly words: string },
) =>
  h.li
    .class(cn("border-t bg-muted", options.class))
    .children(
      h.span
        .class(
          cn(
            "sticky left-0 inline-block px-4 pt-2 pb-1.5 text-2xs font-medium tracking-wide text-faint-foreground uppercase",
          ),
        )
        .children(options.words),
    );

/**
 * Words on a track that are not at a moment, such as why a stage did
 * nothing: at the start of the track, held in place while it scrolls, on
 * the card's colour so a break behind it does not run through them.
 */
export const TrackNote = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "sticky left-[212px] z-[3] mx-1.5 my-2.5 inline-block max-w-[calc(100vw-260px)] rounded-xs bg-card px-1.5 py-1 text-xs text-muted-foreground",
      options.class,
    ),
  );

/** A row's name, held in place while the track scrolls. */
export const TrackName = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "sticky left-0 z-10 flex min-h-12 min-w-0 flex-col justify-center gap-0.5 bg-card px-4 py-2 group-data-[chosen=true]/row:bg-accent",
      options.class,
    ),
  );

/** The track: what is drawn on it sits inside `TrackBox`. */
export const TrackCell = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "relative min-h-12 min-w-0 group-data-[chosen=true]/row:bg-accent",
      options.class,
    ),
  );

/**
 * The box the axis runs across: a place's `left` is measured in it, and
 * `100%` is its width. Room is left after it for the last words.
 */
export const TrackBox = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("absolute inset-y-0 right-48 left-3", options.class));

/** A break: time over a second, folded to a fixed width. For the eye only. */
export const TrackBreak = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & At & { readonly width: number },
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "pointer-events-none absolute inset-y-0 border-x border-dashed border-input bg-[repeating-linear-gradient(135deg,transparent_0_5px,var(--chart-grid)_5px_6px)]",
        options.class,
      ),
    )
    .style({ left: options.left, width: `${options.width}px` });

const barTones = {
  success: "bg-success",
  destructive: "bg-destructive",
  /** Several alike, drawn as one: striped. */
  run: "bg-[repeating-linear-gradient(90deg,var(--destructive)_0_9px,transparent_9px_12px)]",
  /** Still to come: an outline. */
  next: "border-[1.5px] border-dashed border-faint-foreground bg-transparent",
} as const;

export type TrackBarTone = keyof typeof barTones;

/**
 * A bar from `left`, `width` wide (never narrower than 6 px): a button,
 * which the caller names and gives its press.
 */
export const TrackBar = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption &
    At & {
      readonly width: string;
      readonly tone: TrackBarTone;
      readonly chosen?: boolean | undefined;
    },
) =>
  h.button
    .attrs({
      type: "button",
      "data-tone": options.tone,
      "aria-pressed": options.chosen === true ? "true" : "false",
    })
    .class(
      cn(
        "absolute top-1/2 z-[1] -mt-[9px] h-[18px] min-w-1.5 cursor-pointer rounded-xs outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
        barTones[options.tone],
        options.chosen === true && "outline-2 outline-foreground",
        options.class,
      ),
    )
    .style({ left: options.left, width: options.width });

/**
 * Where a bar crosses a break: a slanted cut, so a 30-second bar reads as
 * carrying the folded time inside it.
 */
export const TrackCut = <Msg>(h: Html.H<Msg>, options: ClassOption & At) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "pointer-events-none absolute top-1/2 z-[2] -mt-3 h-6 w-[7px] -skew-x-[18deg] bg-card",
        options.class,
      ),
    )
    .style({ left: options.left });

const dotTones = {
  success: "bg-success",
  destructive: "bg-destructive",
  link: "bg-link",
} as const;

/** A moment: a dot on the track. */
export const TrackDot = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & At & { readonly tone: keyof typeof dotTones },
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "absolute top-1/2 -mt-[5px] -ml-[5px] size-2.5 rounded-full",
        dotTones[options.tone],
        options.class,
      ),
    )
    .style({ left: options.left });

const labelTones = {
  default: "text-muted-foreground",
  success: "text-success",
  destructive: "text-destructive",
  link: "text-link",
  faint: "text-faint-foreground",
} as const;

export type TrackLabelTone = keyof typeof labelTones;

/**
 * Words on the track at `left`, on the card's colour so they read over a
 * break: beside a bar (`middle`), under a wait (`below`) or at the top
 * (`above`).
 */
export const TrackLabel = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption &
    At & {
      readonly tone?: TrackLabelTone | undefined;
      readonly place?: "middle" | "below" | "above" | undefined;
      readonly mono?: boolean | undefined;
    },
) =>
  h.span
    .class(
      cn(
        "pointer-events-none absolute z-[3] rounded-xs bg-card px-[3px] whitespace-nowrap",
        options.mono === true ? "font-mono text-2xs" : "text-xs",
        options.place === "below"
          ? "top-[calc(50%+6px)]"
          : options.place === "above"
            ? "top-1"
            : "top-1/2 -translate-y-1/2",
        labelTones[options.tone ?? "default"],
        options.class,
      ),
    )
    .style({ left: options.left });

/** A wait: a dotted line from `left`, `width` wide. For the eye only. */
export const TrackWait = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & At & { readonly width: string },
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "pointer-events-none absolute top-1/2 h-0 border-t-[1.5px] border-dotted border-faint-foreground",
        options.class,
      ),
    )
    .style({ left: options.left, width: options.width });

const flagTones = {
  link: "border-link",
  destructive: "border-destructive",
  faint: "border-faint-foreground",
} as const;

/** A mark of something done at a moment: a line down the track. */
export const TrackFlag = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & At & { readonly tone: keyof typeof flagTones },
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "pointer-events-none absolute inset-y-1.5 w-0 border-l-[1.5px]",
        flagTones[options.tone],
        options.class,
      ),
    )
    .style({ left: options.left });

/** A clock along the top, where a burst begins. For the eye only. */
export const TrackTick = <Msg>(h: Html.H<Msg>, options: ClassOption & At) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "absolute top-2 -translate-x-0.5 font-mono text-2xs whitespace-nowrap text-faint-foreground",
        options.class,
      ),
    )
    .style({ left: options.left });

/** A break's length, inside the break. For the eye only. */
export const TrackBreakLabel = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & At & { readonly width: number },
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "absolute top-6 flex justify-center font-mono text-2xs whitespace-nowrap text-muted-foreground",
        options.class,
      ),
    )
    .style({ left: options.left, width: `${options.width}px` });

const markTones = {
  done: "bg-success text-destructive-foreground",
  failed: "bg-destructive text-destructive-foreground",
  waiting: "border-2 border-warning",
  idle: "border-[1.5px] border-dashed border-faint-foreground",
} as const;

export type StageMarkState = keyof typeof markTones;

/**
 * How a stage stands, as a round mark: done, failed, waiting or idle. It
 * is hidden from a screen reader: say the state in words beside it.
 */
export const StageMark = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly state: StageMarkState },
) =>
  h.span
    .attrs({ "aria-hidden": "true", "data-state": options.state })
    .class(
      cn(
        "grid size-4 shrink-0 place-items-center rounded-full",
        markTones[options.state],
        options.class,
      ),
    )
    .children(
      options.state === "done" && Icons.Check(h, 10),
      options.state === "failed" && Icons.Cross(h, 10),
    );

/** What is still to come: a dashed outline at `left`. For the eye only. */
export const TrackNext = <Msg>(h: Html.H<Msg>, options: ClassOption & At) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "absolute top-1/2 -mt-[9px] h-[18px] w-[22px] rounded-xs border-[1.5px] border-dashed border-faint-foreground",
        options.class,
      ),
    )
    .style({ left: options.left });

/**
 * One line of a track read as a list, where there is no room for an axis:
 * the time since the line before in the margin, then what happened, which
 * the caller adds as children. The margin's text stays on one line, unless
 * it says where to break (a newline).
 */
export const TrackListItem = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly gap: string },
) =>
  h.li
    .class(
      cn(
        "grid grid-cols-[84px_minmax(0,1fr)] items-baseline gap-2 py-0.5",
        options.class,
      ),
    )
    .children(
      h.span
        .class(
          cn(
            "text-right font-mono text-2xs whitespace-pre text-faint-foreground",
          ),
        )
        .children(options.gap),
    );

const swatches = {
  success: "bg-success",
  destructive: "bg-destructive",
  next: "border-[1.5px] border-dashed border-faint-foreground",
  folded:
    "border border-dashed border-input bg-[repeating-linear-gradient(135deg,transparent_0_3px,var(--input)_3px_4px)]",
} as const;

/**
 * What each mark on a track means, in a line under the rows. For the eye
 * only; an item's `title` says more to a pointer.
 */
export const TrackLegend = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly items: ReadonlyArray<{
      readonly swatch: keyof typeof swatches;
      readonly label: string;
      readonly title?: string | undefined;
    }>;
  },
) =>
  h.div
    .attr("aria-hidden", "true")
    .class(
      cn(
        "flex flex-wrap gap-x-3.5 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground",
        options.class,
      ),
    )
    .children(
      options.items.map((item) =>
        h.span
          .key(item.label)
          .attrs({ title: item.title })
          .class(cn("inline-flex items-center gap-1.5"))
          .children(
            h.i.class(
              cn("inline-block h-2 w-3.5 rounded-xs", swatches[item.swatch]),
            ),
            item.label,
          ),
      ),
    );
