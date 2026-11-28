/**
 * The home page, `/`: the Home screen of `docs/mockups/marketing.html`,
 * section for section and word for word. The sections whose content will
 * change (logos, tiles, channels) are laid out from `Content.ts`; each of
 * the others is a file under `home/`.
 *
 * The page is rendered on the server and has no script: it keeps no Model
 * and takes no message.
 */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { both, receive, send } from "../Content.ts";
import { LogoSprite } from "../components/Logo.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Links } from "../Links.ts";
import { Closing } from "./home/Closing.ts";
import { Features } from "./home/Features.ts";
import { Hero } from "./home/Hero.ts";
import { Channels, Portal } from "./home/Portal.ts";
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
    Head.title("Durablehooks: receive and send webhooks, reliably"),
    HtmlHead.lang("en"),
    HtmlHead.meta({
      name: "description",
      content:
        "Open-source webhook infrastructure on Cloudflare, for the webhooks you receive and the ones you send your customers.",
    }),
  ],
  view: (h) => {
    const { links } = h.props;
    return SiteFrame(h, {
      links,
      children: [
        LogoSprite(h),
        Hero(h, { links }),
        Providers(h),
        Features(h, { band: receive }),
        Features(h, { band: send, after: [Channels(h), Portal(h)] }),
        Features(h, { band: both }),
        Tools(h, { links }),
        Production(h),
        Closing(h, { links }),
      ],
    });
  },
});
