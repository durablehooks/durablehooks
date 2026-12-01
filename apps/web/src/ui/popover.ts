/**
 * A popover: something small to act on, opened from a button and placed
 * beside it (a list's columns, chosen in a form). The parts of the kit's
 * headless Popover, each with a look. The kit does the work (placing the
 * popup, focus, closing on Escape or a press outside); the parent's Model
 * says whether it is open.
 *
 * A menu (`#ui/menu`) is for a list of actions; this is for a form or
 * anything else that is not one.
 */
import type { Component } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Popover } from "@effect/ui-kit";
import { cn } from "#lib/cn";

/** What a `Popover`'s `view` closure receives. */
export type PopoverParts = Component.Headless.Parts<typeof Popover>;

interface ClassOption {
  readonly class?: string | undefined;
}

const popup =
  "w-72 max-w-[var(--available-width)] origin-[var(--transform-origin)] rounded-lg border bg-popover p-3 " +
  "text-[13px] leading-snug text-foreground shadow-float outline-none " +
  "transition-[opacity,scale] duration-150 ease-out " +
  "data-[starting-style]:scale-95 data-[starting-style]:opacity-0 " +
  "data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[ending-style]:duration-100 " +
  "data-[instant]:transition-none motion-reduce:scale-100!";

/**
 * Places the popup beside its trigger. Put it in the portal, and a
 * `PopoverPopup` inside it:
 * `popover.portal(h.dialog)?.children(PopoverPositioner(h, popover).children(PopoverPopup(h, popover)...))`.
 */
export const PopoverPositioner = <Msg>(
  h: Html.H<Msg>,
  popover: Pick<PopoverParts, "positioner">,
  options: ClassOption = {},
) => popover.positioner(h.div.class(cn("outline-none", options.class)));

/** The panel with what the popover holds. */
export const PopoverPopup = <Msg>(
  h: Html.H<Msg>,
  popover: Pick<PopoverParts, "popup">,
  options: ClassOption = {},
) => popover.popup(h.div.class(cn(popup, options.class)));

/** The popover's heading, small, as a menu's label is. */
export const PopoverTitle = <Msg>(
  h: Html.H<Msg>,
  popover: Pick<PopoverParts, "title">,
  options: ClassOption = {},
) =>
  popover.title(
    h.h2.class(cn("mb-1 text-xs font-medium text-foreground", options.class)),
  );
