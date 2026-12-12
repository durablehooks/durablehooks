/**
 * Orbit keeps the event inside the d. Use a blue dot beside the name
 * and a single colour on small tiles, as in brand/favicon.svg.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

export const Orbit = <Msg>(h: Html.H<Msg>, size: number, accent = false) =>
  h.svg
    .attrs({
      width: String(size),
      height: String(size),
      viewBox: "0 0 64 64",
      fill: "currentColor",
      "aria-hidden": "true",
    })
    .children(
      h.path.attr("d", "M45 2H59V36A27 27 0 1 1 32 9V23A13 13 0 1 0 45 36Z"),
      h.circle
        .attrs({ cx: "32", cy: "36", r: "7.5" })
        .class(cn(accent && "fill-link")),
    );

const sizes = {
  xs: { box: "size-5 rounded-sm", icon: 16 },
  sm: { box: "size-6 rounded-md", icon: 20 },
  lg: { box: "size-10 rounded-xl", icon: 32 },
} as const;

/** The classes of the square, for the element that holds the mark: a link, a `span`. */
export const markVariants = (
  options: {
    readonly size?: keyof typeof sizes | undefined;
    readonly class?: string | undefined;
  } = {},
): string =>
  cn(
    "grid shrink-0 place-items-center bg-primary text-primary-foreground no-underline",
    sizes[options.size ?? "sm"].box,
    options.class,
  );

/** Orbit, at the size that fits a square of `size`. */
export const MarkIcon = <Msg>(
  h: Html.H<Msg>,
  options: { readonly size?: keyof typeof sizes | undefined } = {},
) => Orbit(h, sizes[options.size ?? "sm"].icon);

/** The mark, as decoration: beside a name that already says whose it is. */
export const Mark = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly size?: keyof typeof sizes | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(markVariants(options))
    .children(MarkIcon(h, options));
