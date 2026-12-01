/**
 * Where something goes: a source on one side, an arrow, and on the other
 * side everything it is sent on to. One row a source, ruled off from the
 * next. On a narrow screen the two sides stack and the arrow goes.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

interface ClassOption {
  readonly class?: string | undefined;
}

const sides = {
  /** Both sides as wide: an end on each, said in full. */
  even: "grid-cols-[minmax(0,1fr)_56px_minmax(0,1fr)]",
  /** The start narrower, for a name on the left and several on the right. */
  narrow: "grid-cols-[minmax(0,2fr)_56px_minmax(0,3fr)]",
} as const;

/** One row: a `FlowSide`, a `FlowArrow`, a `FlowSide`. */
export const Flow = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly sides?: keyof typeof sides | undefined;
  } = {},
) =>
  h.div.class(
    cn(
      "grid items-stretch border-b last:border-b-0 max-sm:grid-cols-1",
      sides[options.sides ?? "even"],
      options.class,
    ),
  );

export const FlowSide = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("min-w-0 px-4 py-3.5", options.class));

export const FlowArrow = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .attr("aria-hidden", "true")
    .class(
      cn("grid place-items-center text-input max-sm:hidden", options.class),
    )
    .children(Icons.Arrow(h));

/** One of several things on a side, set off from the one above by a dashed rule. */
export const FlowEnd = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "[&+&]:mt-3 [&+&]:border-t [&+&]:border-dashed [&+&]:pt-3",
      options.class,
    ),
  );

/** What an end is called, with room after it for a fact about it. */
export const FlowName = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("flex items-center gap-2 font-medium", options.class));

/**
 * The address of an end, as a machine reads it. Put the address in a
 * `span`, which is cut when it runs long, and anything that acts on it
 * (a copy button) after.
 */
export const FlowAddress = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "mt-0.5 flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground [&>span]:truncate",
      options.class,
    ),
  );

/**
 * One end named on its own, as a small framed label, where a side lists
 * several without their addresses: an icon (optional) and a name.
 */
export const FlowChip = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(
    cn(
      "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-background px-2 py-0.5 text-sm font-medium [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
      options.class,
    ),
  );
