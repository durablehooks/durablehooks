/**
 * How a figure moved against an earlier one, beside the words that say it:
 * an arrow up or down, or none for no change, in a colour that says
 * whether the move is good news, bad news or neither. Rising is not good
 * in itself: more failures is bad, more traffic is neither.
 *
 * The arrow is for the eye; the words carry the meaning.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

export type TrendDirection = "up" | "down" | "flat";

const tones = {
  good: "text-success",
  bad: "text-destructive",
  neutral: "text-muted-foreground",
} as const;

export type TrendTone = keyof typeof tones;

const arrows: Readonly<Record<TrendDirection, string | null>> = {
  up: "↑",
  down: "↓",
  flat: null,
};

export const Trend = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly direction: TrendDirection;
    readonly tone: TrendTone;
    readonly class?: string | undefined;
  },
) => {
  const arrow = arrows[options.direction];
  // The words are the caller's children, added after the arrow.
  return h.span
    .attr("data-slot", "trend")
    .attr("data-direction", options.direction)
    .class(
      cn(
        "inline-flex items-center gap-0.5",
        tones[options.tone],
        options.class,
      ),
    )
    .children(
      arrow !== null && h.span.attr("aria-hidden", "true").children(arrow),
    );
};
