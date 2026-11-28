/**
 * What happened to one thing, in order, down a line: each try at a
 * delivery, with a mark that says how it went.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

const tones = {
  /** It happened, and that is all there is to say. */
  neutral: "before:border-input before:bg-card",
  success: "before:border-success before:bg-success",
  destructive: "before:border-destructive before:bg-destructive",
} as const;

export type TimelineTone = keyof typeof tones;

export const Timeline = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.ol.class(cn("ml-[3px] border-l", options.class));

/**
 * One event: a few words on a line, which wrap under each other when
 * there is no room. A `TimelineNote` inside takes a line of its own.
 */
export const TimelineItem = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly tone?: TimelineTone | undefined } = {},
) =>
  h.li.attr("data-tone", options.tone ?? "neutral").class(
    cn(
      "relative flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 pb-2.5 pl-[18px] last:pb-0",
      // The mark sits on the line.
      "before:absolute before:top-1.5 before:-left-1 before:size-[7px] before:rounded-full before:border-[1.5px]",
      tones[options.tone ?? "neutral"],
      options.class,
    ),
  );

/** Why an event went as it did, under the event's own line. */
export const TimelineNote = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(cn("basis-full text-xs text-muted-foreground", options.class));
