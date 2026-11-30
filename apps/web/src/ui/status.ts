/**
 * How something stands, as a dot and a word: delivered, failed, pending,
 * or nothing to say. The dot never carries the meaning alone: a status is
 * always a dot beside words.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

const tones = {
  success: "bg-success",
  destructive: "bg-destructive",
  /** Still open: a ring, not a filled dot. */
  warning: "border-2 border-warning",
  /** Nothing happened, and nothing will. */
  none: "border-[1.5px] border-input",
  neutral: "bg-faint-foreground",
} as const;

const sizes = {
  default: "size-2",
  sm: "size-1.5",
} as const;

export type Tone = keyof typeof tones;

interface ClassOption {
  readonly class?: string | undefined;
}

/** The dot alone. It is hidden from a screen reader: say the status in words beside it. */
export const Dot = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly tone: Tone;
    readonly size?: keyof typeof sizes | undefined;
  },
) =>
  h.span
    .attrs({ "aria-hidden": "true", "data-tone": options.tone })
    .class(
      cn(
        "inline-block shrink-0 rounded-full",
        sizes[options.size ?? "default"],
        tones[options.tone],
        options.class,
      ),
    );

/** A dot and the words that go with it, kept on one line. */
export const Status = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(
    cn("inline-flex items-center gap-1.5 whitespace-nowrap", options.class),
  );

/** A row of small dots: several statuses at a glance, before the words. */
export const DotRow = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span
    .attr("aria-hidden", "true")
    .class(cn("mr-0.5 inline-flex items-center gap-0.5", options.class));

/**
 * "Live", with its pulse: what is shown is kept up to date as it happens.
 * Given `live: false`, the quieter words given instead, beside a dot that
 * does not move, for something kept up to date less eagerly: the dot never
 * claims more than the words. The words are read out when they change.
 */
export const Live = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly live?: boolean | undefined;
    readonly quiet?: string | undefined;
  } = {},
) => {
  const live = options.live ?? true;
  return h.span
    .attr("aria-live", "polite")
    .attr("data-live", live ? "true" : "false")
    .class(
      cn(
        "inline-flex items-center gap-1.5 text-xs text-muted-foreground",
        options.class,
      ),
    )
    .children(
      live
        ? h.span
            .attr("aria-hidden", "true")
            .class(
              cn(
                "relative size-1.5 rounded-full bg-success",
                "before:absolute before:inset-0 before:animate-pulse-ring before:rounded-full before:bg-success",
              ),
            )
        : h.span
            .attr("aria-hidden", "true")
            .class(cn("size-1.5 rounded-full bg-faint-foreground")),
      live ? "Live" : (options.quiet ?? ""),
    );
};
