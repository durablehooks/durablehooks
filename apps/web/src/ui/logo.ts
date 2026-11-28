/**
 * The mark: a hook on a square of ink. The public site and the dashboard
 * both open with it.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

const sizes = {
  sm: { box: "size-6 rounded-md", icon: 15 },
  lg: { box: "size-10 rounded-xl", icon: 22 },
} as const;

/** The classes of the square, for the element that holds the hook: a link, a `span`. */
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

/** The hook, at the size that fits a square of `size`. */
export const MarkIcon = <Msg>(
  h: Html.H<Msg>,
  options: { readonly size?: keyof typeof sizes | undefined } = {},
) => Icons.Hook(h, sizes[options.size ?? "sm"].icon);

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
