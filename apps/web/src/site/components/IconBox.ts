/**
 * The small square an icon sits in above a feature's title, filled with
 * the colour of the direction the feature belongs to: blue for receiving,
 * orange for delivering, both for both, and ink for a tool.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

const tones = {
  in: "bg-linear-to-br from-inbound-from to-inbound-to text-spectrum-foreground shadow-inbound",
  out: "bg-linear-to-br from-outbound-from to-outbound-to text-spectrum-foreground shadow-outbound",
  both: "spectrum text-spectrum-foreground shadow-outbound",
  tool: "bg-primary text-primary-foreground",
} as const;

export type IconBoxTone = keyof typeof tones;

export const IconBox = <M>(
  h: Html.H<M>,
  options: { readonly tone: IconBoxTone; readonly class?: string | undefined },
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "mb-3 grid size-8 shrink-0 place-items-center rounded-lg",
        tones[options.tone],
        options.class,
      ),
    );
