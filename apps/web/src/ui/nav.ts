/**
 * Navigation between addresses inside a screen: the list down the side of
 * a screen with sections. Each is a link, and the one for the address
 * being shown is marked `aria-current="page"`. Moving between screens is the
 * sidebar's (`sidebar.ts`).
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
