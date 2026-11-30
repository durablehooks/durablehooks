/**
 * A few choices in one frame, of which one is current: a time window, a
 * way to read a body. Each is a link when the choice is in the address,
 * and a button when it is in the Model.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

const item =
  "inline-flex h-6 items-center gap-1 rounded-xs px-2.5 text-xs whitespace-nowrap text-muted-foreground no-underline " +
  "transition-colors duration-150 hover:text-foreground";

const current = "bg-accent font-medium text-foreground";

export const Segmented = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.div
    .attrs({ role: "group", "aria-label": options.label })
    .class(
      cn("inline-flex gap-0.5 rounded-md border bg-card p-0.5", options.class),
    );

/** A choice that is a link. */
export const SegmentedLink = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly href: string;
    readonly current: boolean;
  },
) =>
  h.a
    .attrs({
      href: options.href,
      "aria-current": options.current ? "true" : undefined,
    })
    .class(cn(item, options.current && current, options.class));

/** A choice that is a button. */
export const SegmentedButton = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly current: boolean },
) =>
  h.button
    .attrs({
      type: "button",
      "aria-pressed": options.current ? "true" : "false",
    })
    .class(cn(item, options.current && current, options.class));
