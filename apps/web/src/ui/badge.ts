/**
 * A badge: a word or a count set apart from the text beside it, such as
 * "Sign-in off" beside an environment's name or "40 failed" beside a tab.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

const base =
  "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 text-2xs leading-4.5 font-medium whitespace-nowrap";

const variants = {
  /** A fact about the thing it sits beside. */
  outline: "bg-muted text-muted-foreground",
  /** A count. */
  count: "border-transparent bg-accent text-muted-foreground",
  solid: "border-transparent bg-primary text-primary-foreground",
  success: "border-transparent bg-success/10 text-success",
  warning: "border-transparent bg-warning/15 text-foreground",
  destructive: "border-transparent bg-destructive/10 text-destructive",
} as const;

export type BadgeVariant = keyof typeof variants;

/** The badge's classes, for an element that should look like one. */
export const badgeVariants = (
  options: {
    readonly variant?: BadgeVariant | undefined;
    readonly class?: string | undefined;
  } = {},
): string => cn(base, variants[options.variant ?? "outline"], options.class);

export const Badge = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly variant?: BadgeVariant | undefined;
    readonly class?: string | undefined;
  } = {},
) => h.span.class(badgeVariants(options));
