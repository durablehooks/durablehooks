/**
 * The site's footer: the mark, one line about what this is, and the few
 * links worth having at the bottom of every page.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Mark } from "#ui/logo";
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
  h.footer.class(cn("border-t py-12 text-sm text-muted-foreground")).children(
    Wrap(h, {
      class: cn("grid grid-cols-2 gap-8 md:grid-cols-6", options.class),
    }).children(
      h.div
        .class(cn("col-span-2 space-y-3"))
        .children(
          h.div
            .class(
              cn(
                "inline-flex items-center gap-2 text-base font-semibold text-foreground",
              ),
            )
            .children(Mark(h, { size: "xs" }), "Durablehooks"),
          h.p.class(cn("max-w-52")).children(footerTagline),
        ),
      Object.entries({
        Product: ["pricing", "compare", "tools", "changelog"],
        Developers: ["docs", "guides", "github", "blog"],
        Support: ["support", "status", "security", "reliability"],
        Legal: ["privacy", "terms", "licence"],
      }).map(([title, keys]) =>
        h.div
          .key(title)
          .class(cn("flex flex-col items-start gap-3"))
          .children(
            h.h2.class(cn("font-medium text-foreground")).children(title),
            footerLinks
              .filter((item) => keys.includes(item.link))
              .map((item) =>
                h.a
                  .key(item.link)
                  .attr("href", options.links[item.link])
                  .class(cn("hover:text-foreground"))
                  .children(item.label),
              ),
          ),
      ),
    ),
  );
