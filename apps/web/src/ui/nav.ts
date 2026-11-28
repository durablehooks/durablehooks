/**
 * Navigation between addresses: the row of tabs under the top bar, and the
 * list down the side of a screen with sections. Both are links, and the
 * one for the address being shown is marked `aria-current="page"`.
 *
 * The kit's `Tabs` is for panels on one address. These are for addresses.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

interface LinkOptions extends ClassOption {
  readonly href: string;
  readonly current: boolean;
}

export const TabNav = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.nav.attr("aria-label", options.label).class(
    cn(
      // On a narrow screen the tabs scroll sideways, with no bar drawn.
      "flex gap-0.5 overflow-x-auto border-b px-3 [scrollbar-width:none]",
      options.class,
    ),
  );

export const TabNavLink = <Msg>(h: Html.H<Msg>, options: LinkOptions) =>
  h.a
    .attrs({
      href: options.href,
      "aria-current": options.current ? "page" : undefined,
    })
    .class(
      cn(
        "relative flex items-center gap-1.5 px-2.5 pt-2 pb-2.5 whitespace-nowrap text-muted-foreground no-underline",
        "transition-colors duration-150 hover:text-foreground",
        // The line under the current tab sits on the bar's own border.
        "after:absolute after:inset-x-2.5 after:-bottom-px after:h-0.5",
        options.current && "text-foreground after:bg-foreground",
        options.class,
      ),
    );

export const SideNav = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.nav
    .attr("aria-label", options.label)
    .class(
      cn(
        "flex flex-col gap-0.5 max-md:flex-row max-md:overflow-x-auto",
        options.class,
      ),
    );

export const SideNavLink = <Msg>(h: Html.H<Msg>, options: LinkOptions) =>
  h.a
    .attrs({
      href: options.href,
      "aria-current": options.current ? "page" : undefined,
    })
    .class(
      cn(
        "rounded-md px-2.5 py-1.5 whitespace-nowrap text-muted-foreground no-underline",
        "transition-colors duration-150 hover:text-foreground",
        options.current && "bg-accent font-medium text-foreground",
        options.class,
      ),
    );
