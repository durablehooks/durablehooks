/**
 * The site's footer: the mark, one line about what this is, and the few
 * links worth having at the bottom of every page.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";
import { markVariants } from "#ui/logo";
import { footerLinks, footerTagline } from "../Content.ts";
import type { Links } from "../Links.ts";
import { Wrap } from "./Layout.ts";

export const SiteFooter = <M>(
  h: Html.H<M>,
  options: {
    readonly links: Links;
    /** Its content's column: the site's by default, wider under the docs. */
    readonly class?: string | undefined;
  },
) =>
  h.footer.class(cn("border-t py-5.5 text-xs text-muted-foreground")).children(
    Wrap(h, {
      class: cn("flex flex-wrap items-center gap-x-4.5 gap-y-2", options.class),
    }).children(
      h.span
        .attr("aria-hidden", "true")
        .class(markVariants({ class: cn("size-5 rounded-sm") }))
        .children(Icons.Hook(h, 12)),
      h.span.children(footerTagline),
      h.span.class(cn("flex-1")),
      footerLinks.map((item) =>
        h.a
          .key(item.link)
          .attr("href", options.links[item.link])
          .class(
            cn(
              "text-muted-foreground no-underline transition-colors duration-150 hover:text-foreground",
            ),
          )
          .children(item.label),
      ),
    ),
  );
