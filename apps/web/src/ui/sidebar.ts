/**
 * The frame of an app with screens to move between: a bar across the top
 * of the window, with what the app is about at its start (the mark, then
 * switchers or a name, one after the other as a path) and what every screen
 * shares after it (a search, whether it is live); under it, a sidebar down
 * the left with the screens as links and a footer, and beside that the
 * content.
 *
 * Below `md` the bar wraps: the mark, the path and the sidebar's menu
 * button stay on its first line, and what is marked `ShellBarRow` takes a
 * line of its own under it (the search). The sidebar is then a disclosure
 * the button opens and closes, laid out in the page's flow under the bar,
 * so nothing covers the content or scrolls sideways. Whether it is open is
 * the parent's to keep.
 *
 * From `md` up the bar stays at the top as the content scrolls, and the
 * sidebar stays under it. A panel that stays as a list scrolls
 * (`#ui/split`) stays under it too, `top-13`, the bar's height.
 *
 * It knows nothing of what the screens are. The dashboard and the control
 * plane are both drawn with it.
 */
import type { View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

/** A reference to the folded bar's button, to put focus back on it. */
export type SidebarToggleRef = ReturnType<typeof sidebarToggleRef>;

/** Makes a `SidebarToggleRef`, named for the app that holds it. */
export const sidebarToggleRef = (name: string) => Html.ref(name, "button");

interface ClassOption {
  readonly class?: string | undefined;
}

/** The window: the `ShellBar`, then `ShellBody`. */
export const Shell = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("min-h-screen bg-background", options.class));

/**
 * The bar across the top of the window, the page's banner. From `md` up
 * it is one line, `h-13`, and stays as the page scrolls.
 */
export const ShellBar = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.header.class(
    cn(
      "z-20 flex min-h-13 flex-wrap items-center gap-x-1.5 gap-y-2 border-b bg-muted px-4 py-2 max-sm:gap-x-1",
      "md:sticky md:top-0 md:h-13 md:flex-nowrap md:gap-x-2 md:py-0 md:pr-5",
      options.class,
    ),
  );

/**
 * Wraps something of the bar onto a line of its own under it below `md`
 * (the search), after everything that is not.
 */
export const shellBarRow = cn("max-md:order-last max-md:basis-full");

/** Between the parts of the bar's path: the mark, a workspace, an environment. */
export const ShellBarSlash = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      cn(
        "shrink-0 text-xl leading-none font-extralight text-input select-none",
        options.class,
      ),
    )
    .children("/");

/** Pushes what follows it to the bar's end. */
export const ShellBarSpacer = <Msg>(h: Html.H<Msg>) =>
  h.span.class(cn("flex-1"));

/** Under the bar: the sidebar, then the content beside it (`ShellMain`). */
export const ShellBody = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("md:flex", options.class));

/**
 * The sidebar. From `md` up it runs from the bar to the foot of the window
 * and stays as the content scrolls; below, it is what the bar's menu
 * button opens.
 */
export const Sidebar = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.aside.class(
    cn(
      "bg-muted",
      "md:sticky md:top-13 md:flex md:h-[calc(100vh-3.25rem)] md:w-58 md:shrink-0 md:flex-col md:border-r",
      options.class,
    ),
  );

/**
 * The button on the bar that opens the sidebar on a narrow window, and
 * closes it. Only shown below `md`. It says which element it opens
 * (`controls`, that element's `id`) and whether it is open. Give it a
 * `ref` so focus can come back to it when Escape closes what it opened.
 */
export const SidebarToggle = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly open: boolean;
    readonly controls: string;
    readonly onPress: Msg;
    readonly label?: string | undefined;
    readonly ref?: SidebarToggleRef | undefined;
  },
) =>
  (options.ref === undefined ? h.button : h.button.ref(options.ref))
    .attrs({
      type: "button",
      "aria-expanded": options.open ? "true" : "false",
      "aria-controls": options.controls,
      "aria-label": options.label ?? "Menu",
    })
    .on("click", options.onPress)
    .class(
      cn(
        "grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground md:hidden",
        "transition-colors duration-150 hover:bg-accent hover:text-foreground",
        options.class,
      ),
    )
    .children(options.open ? Icons.X(h) : Icons.Menu(h));

/**
 * Everything in the sidebar: the screens and the footer. Below `md` it is
 * hidden until the toggle opens it.
 */
export const SidebarContent = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly id: string; readonly open: boolean },
) =>
  h.div
    .attr("id", options.id)
    .class(
      cn(
        "flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 py-3",
        "max-md:gap-4 max-md:border-b max-md:px-4",
        !options.open && "max-md:hidden",
        options.class,
      ),
    );

/** The screens, as a navigation landmark. Its children are `SidebarSection`s. */
export const SidebarNav = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.nav
    .attr("aria-label", options.label)
    .class(cn("flex flex-col gap-5 max-md:gap-4", options.class));

/** A group of items, with a heading when it is not the first and obvious one. */
export const SidebarSection = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly heading?: string | undefined } = {},
) =>
  h.div
    .class(cn("flex flex-col gap-0.5", options.class))
    .forward((items) =>
      h.div.children(
        options.heading !== undefined &&
          h.h2
            .class(
              cn(
                "px-2 pb-1 text-2xs font-medium tracking-wide text-faint-foreground uppercase",
              ),
            )
            .children(options.heading),
        items,
      ),
    );

/**
 * One screen to go to: an icon, its name, and after it, optionally, what
 * is there now (a count, a badge), with a space of its own so a screen
 * reader does not run the two together. The one shown is marked
 * `aria-current="page"`. An `external` link opens in a tab of its own.
 */
export const SidebarItem = <
  Msg,
  I extends View.Input<Msg, unknown> = never,
  T extends View.Input<Msg, unknown> = never,
>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly href: string;
    readonly label: string;
    readonly current?: boolean | undefined;
    readonly icon?: I | undefined;
    readonly trailing?: T | undefined;
    readonly external?: boolean | undefined;
  },
) =>
  h.a
    .attrs({
      href: options.href,
      "aria-current": options.current === true ? "page" : undefined,
      ...(options.external === true
        ? { target: "_blank", rel: "noreferrer" }
        : {}),
    })
    .class(
      cn(
        "flex h-8 items-center gap-2.5 rounded-md px-2 text-muted-foreground no-underline",
        "transition-colors duration-150 hover:bg-accent hover:text-foreground [&_svg]:shrink-0",
        options.current === true && "bg-accent font-medium text-foreground",
        options.class,
      ),
    )
    .children(
      options.icon,
      h.span.class(cn("min-w-0 flex-1 truncate")).children(options.label),
      options.trailing !== undefined && " ",
      options.trailing,
    );

/** The foot of the sidebar: settings, help, the account. */
export const SidebarFooter = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn("mt-auto flex flex-col gap-0.5 border-t pt-2.5", options.class),
  );

/** The content beside the sidebar: what the bar says of it, then the screen. */
export const ShellMain = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("min-w-0 flex-1", options.class));
