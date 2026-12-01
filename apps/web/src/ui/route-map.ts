/**
 * Where things go, drawn: what sends down one side, what receives down the
 * other, and a line from each to each it goes to. A line may say how its
 * route stands, in a colour and a pattern together (dashed, dotted), never
 * in a colour alone.
 *
 * Every end is a box of one height, so where each line starts and ends is
 * known from the boxes' order, without measuring the page: a box holds
 * what fits in three short lines, cut when it runs long. Each side is
 * centred on the taller one.
 *
 * On a narrow screen the lines go and the two sides stack, so a box that
 * sends should also say where in words there, and the lines are hidden
 * from a screen reader: say the routes in words under the map as well.
 *
 * Presentational: which end is which, and how each route stands, is the
 * caller's to say.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** One line, from a box on the start side to one on the end side, by index. */
export interface RouteLine {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  readonly tone?: "default" | "warning" | "destructive" | undefined;
  readonly pattern?: "solid" | "dashed" | "dotted" | undefined;
  readonly attrs?: Readonly<Record<string, string>> | undefined;
}

/** A box's height and the gap between two, in pixels: `h-21` and `gap-3`. */
const endHeight = 84;
const endGap = 12;

const looks = {
  default: "border bg-card shadow-sm",
  /** Something about it needs a person: a destructive frame. */
  marked: "border border-destructive/40 bg-card shadow-sm",
  /** It is not part of the routes: a dashed frame, and no fill. */
  faint: "border border-dashed border-input bg-transparent",
} as const;

export type RouteEndLook = keyof typeof looks;

const tones = {
  default: "text-chart",
  warning: "text-warning",
  destructive: "text-destructive",
} as const;

const patterns = {
  solid: undefined,
  dashed: "6 4",
  dotted: "1.5 4",
} as const;

/** How tall a side of `count` boxes is. */
const sideHeight = (count: number): number =>
  count === 0 ? 0 : count * endHeight + (count - 1) * endGap;

/**
 * The map: a `RouteSide` of the boxes that send, `RouteLines`, and a
 * `RouteSide` of the boxes that receive, in that order.
 */
export const RouteMap = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .attr("data-slot", "route-map")
    .class(
      cn(
        "grid grid-cols-[minmax(0,20rem)_minmax(3rem,1fr)_minmax(0,22rem)] max-sm:grid-cols-1 max-sm:gap-3",
        options.class,
      ),
    );

/** One side's boxes, centred on the taller side. Its children are `RouteEnd`s. */
export const RouteSide = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("flex min-w-0 flex-col justify-center gap-3", options.class));

/** One box, of the one height every box has: what fits in three short lines. */
export const RouteEnd = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly look?: RouteEndLook | undefined } = {},
) =>
  h.div.class(
    cn(
      "flex h-21 min-w-0 flex-col justify-center rounded-lg px-3 py-2 max-sm:h-auto",
      looks[options.look ?? "default"],
      options.class,
    ),
  );

/**
 * The lines between the sides, given how many boxes each side has. Hidden
 * from a screen reader, and on a narrow screen.
 */
export const RouteLines = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly start: number;
    readonly end: number;
    readonly lines: ReadonlyArray<RouteLine>;
  },
) => {
  const height = Math.max(sideHeight(options.start), sideHeight(options.end));
  /** Where the middle of a side's box is, down the map. */
  const middle = (count: number, index: number): number =>
    (height - sideHeight(count)) / 2 +
    index * (endHeight + endGap) +
    endHeight / 2;
  return h.div
    .attr("aria-hidden", "true")
    .class(cn("min-w-0 max-sm:hidden"))
    .children(
      h.svg
        .attrs({
          width: "100%",
          height: String(height),
          viewBox: `0 0 100 ${height}`,
          preserveAspectRatio: "none",
          fill: "none",
        })
        .class(cn("block"))
        .children(
          options.lines.map((line) => {
            const from = middle(options.start, line.from);
            const to = middle(options.end, line.to);
            return h.path
              .key(line.key)
              .attrs({
                ...line.attrs,
                d: `M0 ${from} C 50 ${from}, 50 ${to}, 100 ${to}`,
                stroke: "currentColor",
                "stroke-width": "1.5",
                "stroke-dasharray": patterns[line.pattern ?? "solid"],
                "vector-effect": "non-scaling-stroke",
                "data-tone": line.tone ?? "default",
              })
              .class(cn(tones[line.tone ?? "default"]));
          }),
        ),
    );
};
