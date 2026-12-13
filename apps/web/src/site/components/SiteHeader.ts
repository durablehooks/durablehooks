/**
 * The site's header: the dashboard's top bar, as someone who is signed
 * out sees it. The mark and the name, the site's links, and the two ways
 * in. It stays at the top of the window as the page scrolls.
 *
 * Below `md` the menu holds Sign in and the optional links. Below
 * `sm` it holds all navigation links. Native details keep it usable
 * without a client script.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { Orbit } from "#ui/logo";
import { quickstartTrigger } from "./Quickstart.ts";
import { headerActions, nav } from "../Content.ts";
import type { LinkName, Links } from "../Links.ts";

const link =
  "rounded-md px-2.5 py-1 text-muted-foreground no-underline transition-colors duration-150 hover:text-foreground";

const menuLink =
  "rounded-md px-2.5 py-2 text-muted-foreground no-underline hover:bg-muted hover:text-foreground";

export const SiteHeader = <M>(
  h: Html.H<M>,
  options: {
    readonly links: Links;
    /** The link to mark as the page being read. */
    readonly current?: LinkName | undefined;
    /** Whether anyone may make an account (`DURABLEHOOKS_SIGNUP_OPEN`). */
    readonly signUpOpen?: boolean | undefined;
  },
) => {
  const { links, current } = options;
  const button =
    options.signUpOpen === true ? headerActions.signUp : headerActions.start;
  const onStart = current === "start" && button === headerActions.start;
  return h.header
    .class(
      cn(
        "suite-header sticky top-0 z-10 flex h-13 items-center gap-2.5 border-b bg-background/85 px-5 backdrop-blur-md max-md:gap-1 max-md:px-3.5",
      ),
    )
    .children(
      h.a
        .attr("href", links.home)
        .class(
          cn(
            "flex items-center gap-1.5 text-base font-semibold tracking-tight text-foreground no-underline",
          ),
        )
        .children(Orbit(h, 24, true), "Durablehooks"),
      h.nav
        .attr("aria-label", "Site")
        .class(cn("ml-3.5 flex gap-0.5 max-md:ml-0 max-sm:hidden"))
        .children(
          nav.map((item) =>
            h.a
              .key(item.link)
              .attrs({
                href: links[item.link],
                "aria-current": item.link === current ? "page" : undefined,
              })
              .class(
                cn(
                  link,
                  item.link === current && "text-foreground",
                  item.optional === true && "max-md:hidden",
                ),
              )
              .children(item.label),
          ),
        ),
      h.span.class(cn("flex-1")),
      h.a
        .attr("href", links[headerActions.signIn.link])
        .class(cn(link, "whitespace-nowrap", !onStart && "max-md:hidden"))
        .children(headerActions.signIn.label),
      current === "home" && button === headerActions.start
        ? h.button
            .attrs(quickstartTrigger)
            .class(buttonVariants({ class: cn("h-7.5 px-3") }))
            .children(button.label)
        : !onStart &&
            h.a
              .attr("href", links[button.link])
              .class(buttonVariants({ class: cn("h-7.5 px-3") }))
              .children(button.label),
      h.details.class(cn("group md:hidden")).children(
        h.summary
          .class(
            cn(
              "flex size-8 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden",
            ),
          )
          .children(
            h.span.class(cn("sr-only")).children("Menu"),
            h.span
              .attr("aria-hidden", "true")
              .class(cn("group-open:hidden"))
              .children(Icons.Menu(h)),
            h.span
              .attr("aria-hidden", "true")
              .class(cn("hidden group-open:block"))
              .children(Icons.X(h)),
          ),
        h.nav
          .attr("aria-label", "Menu")
          .class(
            cn(
              "absolute inset-x-0 top-full flex flex-col gap-0.5 border-b bg-background px-3 py-2 shadow-sm",
            ),
          )
          .children(
            ...nav.map((item) =>
              h.a
                .key(item.link)
                .attrs({
                  href: links[item.link],
                  "aria-current": item.link === current ? "page" : undefined,
                })
                .class(
                  cn(
                    menuLink,
                    item.link === current && "text-foreground",
                    // The bar shows it from `sm` up, unless it is
                    // optional, and the menu is gone from `md` up.
                    item.optional !== true && "sm:hidden",
                  ),
                )
                .children(item.label),
            ),
            h.a
              .key("signIn")
              .attr("href", links[headerActions.signIn.link])
              .class(cn(menuLink))
              .children(headerActions.signIn.label),
          ),
      ),
    );
};
