/**
 * What every page of the site is set in: a way past the header for a
 * keyboard, the header, the page's own content as the `main` landmark,
 * and the footer, which sits at the bottom of the window when the page is
 * shorter than it.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import type { LinkName, Links } from "../Links.ts";
import { SiteFooter } from "./SiteFooter.ts";
import { SiteHeader } from "./SiteHeader.ts";

/**
 * A link past the header, out of sight until it is focused: the first stop
 * for a keyboard. It leads to the page's `main`, `#main`.
 */
export const SkipLink = <M>(h: Html.H<M>) =>
  h.a
    .attr("href", "#main")
    .class(
      cn(
        "absolute -top-12 left-3 z-20 rounded-md bg-primary px-2.5 py-1.5 font-medium text-primary-foreground no-underline focus:top-2.5",
      ),
    )
    .children("Skip to content");

export const SiteFrame = <M, C extends View.Input<M, unknown>>(
  h: Html.H<M>,
  options: {
    readonly links: Links;
    readonly current?: LinkName | undefined;
    /** Whether the header offers to sign up (`SiteHeader`). */
    readonly signUpOpen?: boolean | undefined;
    /** The page itself: the contents of `main`. */
    readonly children: C;
  },
) =>
  h.div.class(cn("flex min-h-screen flex-col")).children(
    SkipLink(h),
    SiteHeader(h, {
      links: options.links,
      current: options.current,
      signUpOpen: options.signUpOpen,
    }),
    h.main.attr("id", "main").class(cn("flex-1")).children(options.children),
    SiteFooter(h, { links: options.links }),
  );
