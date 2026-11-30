/**
 * How full something is against the most it may hold: a thin track with
 * the part used filled in, such as a database against its storage limit.
 *
 * It is a `meter` to a screen reader, named by `label`, with the share as
 * its value; the figures it stands for are written beside it, never left
 * to the bar alone. A sliver always shows, so a little is never drawn as
 * nothing.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

const tones = {
  default: "bg-chart",
  /** Nearing the limit. */
  warning: "bg-warning",
  /** At it, or nearly. */
  destructive: "bg-destructive",
} as const;

export type GaugeTone = keyof typeof tones;

export const Gauge = <Msg>(
  h: Html.H<Msg>,
  options: {
    /** What is measured, for a screen reader: "Storage of production". */
    readonly label: string;
    /** The share used, from 0 to 1; more is drawn full. */
    readonly share: number;
    readonly tone?: GaugeTone | undefined;
    readonly class?: string | undefined;
  },
) => {
  const share = Math.min(1, Math.max(0, options.share));
  return h.span
    .attrs({
      role: "meter",
      "aria-label": options.label,
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-valuenow": (share * 100).toFixed(1),
      "data-slot": "gauge",
    })
    .class(
      cn(
        "block h-1.5 w-full overflow-hidden rounded-full bg-accent",
        options.class,
      ),
    )
    .children(
      h.span
        .class(
          cn(
            "block h-full min-w-0.5 rounded-full",
            tones[options.tone ?? "default"],
          ),
        )
        .style({ width: `${(share * 100).toFixed(2)}%` }),
    );
};
