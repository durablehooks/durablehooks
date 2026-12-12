/**
 * The home page, `/`: laid out as the Home screen of
 * `docs/mockups/marketing-suite.html`, less what the product does not do. The
 * sections whose content will change (logos, tiles, channels) are laid
 * out from `Content.ts`; each of the others is a file under `home/`.
 *
 * The page is rendered on the server and has no script: it keeps no Model
 * and takes no message.
 */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { hero, deliver, homeHead, receive } from "../Content.ts";
import { cn } from "#lib/cn";
import { Icon } from "../components/Icon.ts";
import { Wrap } from "../components/Layout.ts";
import { LogoSprite } from "../components/Logo.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Links } from "../Links.ts";
import { Closing } from "./home/Closing.ts";
import { Features } from "./home/Features.ts";
import { Hero } from "./home/Hero.ts";
import { Production } from "./home/Production.ts";
import { Providers } from "./home/Providers.ts";
import { Tools } from "./home/Tools.ts";

export const HomePage = Html.component({
  name: "HomePage",
  props: Schema.Struct({ links: Links }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [
    Head.title(homeHead.title),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "description", content: homeHead.description }),
  ],
  view: (h) => {
    const { links } = h.props;
    return SiteFrame(h, {
      links,
      children: [
        LogoSprite(h),
        Hero(h, { links }),
        Wrap(h, { class: cn("grid gap-6 pb-12 md:grid-cols-3") }).children(
          hero.proof.map((item) =>
            h.a
              .key(item.link)
              .attr("href", links[item.link])
              .class(
                cn(
                  "flex items-start gap-3 text-sm text-muted-foreground hover:text-foreground",
                ),
              )
              .children(
                Icon(h, item.icon, 19).class(cn("mt-0.5 shrink-0")),
                h.span.children(
                  h.strong
                    .class(
                      cn("mb-1 block text-base font-semibold text-foreground"),
                    )
                    .children(item.title),
                  item.body,
                ),
              ),
          ),
        ),
        Providers(h),
        Features(h, { links, band: receive }),
        Features(h, { links, band: deliver }),
        Tools(h, { links }),
        Production(h),
        Closing(h, { links }),
      ],
    });
  },
});
