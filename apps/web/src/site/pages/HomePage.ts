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
import { deliver, homeHead, receive } from "../Content.ts";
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
  props: Schema.Struct({
    links: Links,
    signUpOpen: Schema.optionalKey(Schema.Boolean),
  }),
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
    const { links, signUpOpen } = h.props;
    return SiteFrame(h, {
      links,
      signUpOpen,
      children: [
        LogoSprite(h),
        Hero(h, { links }),
        Tools(h, { links }),
        Providers(h),
        Features(h, { links, band: receive }),
        Features(h, { links, band: deliver }),
        Production(h),
        Closing(h, { links }),
      ],
    });
  },
});
