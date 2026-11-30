/**
 * A line across the top of a screen's content that says something about
 * all of it: where its configuration comes from, that a thing just made
 * will not be shown again, or that the thing shown is not working as usual.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

const variants = {
  default: "bg-muted text-muted-foreground",
  success: "border-success/30 bg-success/5 text-foreground",
  /** Not as usual, and nothing the person did wrong. */
  warning: "border-warning/40 bg-warning/10 text-foreground",
  destructive: "border-destructive/30 bg-destructive/5 text-foreground",
} as const;

export type BannerVariant = keyof typeof variants;

export const Banner = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly variant?: BannerVariant | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  h.div.class(
    cn(
      "mb-4 flex flex-wrap items-center gap-2.5 rounded-lg border px-3.5 py-2.5 [&_svg]:shrink-0",
      variants[options.variant ?? "default"],
      options.class,
    ),
  );
