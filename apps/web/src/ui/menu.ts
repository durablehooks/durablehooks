/**
 * A menu: the parts of the kit's headless Menu, each with a look. The kit
 * does the work (opening, placing the popup, arrow keys, type-ahead,
 * closing on Escape or a press outside); the parent's Model says whether
 * it is open.
 *
 * From effectcn (https://www.effectcn.com), copied in and owned here.
 * Trimmed to the parts in use: checkbox, radio and submenu items are left
 * out, and can be taken from there when a screen needs them.
 */
import type { Component } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Menu, MenuTriggerOptions } from "@effect/ui-kit";
import { cn } from "#lib/cn";
import {
  type ButtonSize,
  type ButtonVariant,
  buttonVariants,
} from "#ui/button";

/** What a `Menu`'s `view` closure receives. A `ContextMenu`'s parts fit the item helpers too. */
export type MenuParts = Component.Headless.Parts<typeof Menu>;

interface ClassOption {
  readonly class?: string | undefined;
}

const popup =
  "max-h-[var(--available-height)] max-w-[min(320px,var(--available-width))] min-w-[200px] origin-[var(--transform-origin)] " +
  "overflow-y-auto rounded-lg border bg-popover p-1 text-[13px] leading-snug text-foreground shadow-float outline-none " +
  "transition-[opacity,scale] duration-150 ease-out data-[nested]:min-w-[150px] " +
  "data-[starting-style]:scale-95 data-[starting-style]:opacity-0 " +
  "data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[ending-style]:duration-100 " +
  "data-[instant]:transition-none motion-reduce:scale-100!";

const item =
  "relative flex min-h-[30px] cursor-default items-center gap-2 rounded-sm px-2 whitespace-nowrap text-foreground " +
  "no-underline outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground " +
  "data-[popup-open]:bg-accent data-[disabled]:opacity-45 " +
  "[&_svg]:size-[15px] [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

const itemVariants = {
  default: "",
  destructive:
    "text-destructive data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive [&_svg]:text-destructive",
} as const;

const inset = "pl-[30px]";

export type MenuItemVariant = keyof typeof itemVariants;

/** The button that opens the menu. It looks like an outline `Button` unless `variant` says otherwise. */
export const MenuTrigger = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "trigger">,
  options: MenuTriggerOptions &
    ClassOption & {
      readonly variant?: ButtonVariant | undefined;
      readonly size?: ButtonSize | undefined;
    } = {},
) => {
  const { class: className, size, variant = "outline", ...trigger } = options;
  return menu.trigger({
    ...trigger,
    element: h.button.class(
      buttonVariants({ variant, size, class: cn("group", className) }),
    ),
  });
};

/** A chevron for inside a trigger. It turns while the trigger's popup is open. */
export const MenuChevron = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "mr-0.5 ml-1 size-1.5 -translate-y-px rotate-45 border-r-[1.5px] border-b-[1.5px] border-current opacity-60",
        "transition-[rotate,translate] duration-150 group-data-[popup-open]:translate-y-0.5 group-data-[popup-open]:rotate-[225deg]",
        "motion-reduce:transition-none",
        options.class,
      ),
    );

/** The popover the menu places next to its trigger. Put a `MenuPopup` inside. */
export const MenuPositioner = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "positioner">,
  options: ClassOption = {},
) => menu.positioner(h.div.class(cn("outline-none", options.class)));

/** The panel with the items. */
export const MenuPopup = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "popup">,
  options: ClassOption = {},
) => menu.popup(h.div.class(cn(popup, options.class)));

/** An action. `inset` lines its label up with checkbox and radio items. */
export const MenuItem = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "item">,
  options: ClassOption & {
    readonly value: string;
    readonly variant?: MenuItemVariant | undefined;
    readonly inset?: boolean | undefined;
    readonly closeOnClick?: boolean | undefined;
  },
) =>
  menu.item({
    element: h.div.class(
      cn(
        item,
        itemVariants[options.variant ?? "default"],
        options.inset === true && inset,
        options.class,
      ),
    ),
    value: options.value,
    closeOnClick: options.closeOnClick,
  });

/** An item that is a real link. Chain `target` and `rel` on the result. */
export const MenuLinkItem = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "linkItem">,
  options: ClassOption & {
    readonly value: string;
    readonly href: string;
    readonly closeOnClick?: boolean | undefined;
  },
) =>
  menu.linkItem({
    element: h.a.class(cn(item, options.class)).attr("href", options.href),
    value: options.value,
    closeOnClick: options.closeOnClick,
  });

/** A group of items. Give its `MenuLabel` the same `group`. */
export const MenuGroup = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "group">,
  options: ClassOption & { readonly group: string },
) =>
  menu.group({ element: h.div.class(cn(options.class)), group: options.group });

/** The small heading of a group. */
export const MenuLabel = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "groupLabel">,
  options: ClassOption & { readonly group: string },
) =>
  menu.groupLabel({
    element: h.div.class(
      cn(
        "px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground",
        options.class,
      ),
    ),
    group: options.group,
  });

/** A line between items. */
export const MenuSeparator = <Msg>(
  h: Html.H<Msg>,
  menu: Pick<MenuParts, "separator">,
  options: ClassOption = {},
) =>
  menu.separator(h.div.class(cn("-mx-1 my-1 h-px bg-border", options.class)));

/** A keyboard hint at the end of an item. */
export const MenuShortcut = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(
    cn(
      "ml-auto pl-5 text-xs tracking-wider text-muted-foreground",
      options.class,
    ),
  );
