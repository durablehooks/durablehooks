/** The homepage works without JavaScript. Clipboard support enhances the quickstart. */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { homeHead } from "../Content.ts";
import { LogoSprite } from "../components/Logo.ts";
import { QuickstartPopover } from "../components/Quickstart.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Links } from "../Links.ts";
import { ProductPreview } from "./home/ProductPreview.ts";
import { Closing } from "./home/Closing.ts";
import { Features } from "./home/Features.ts";
import { Hero } from "./home/Hero.ts";
import { Production } from "./home/Production.ts";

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
      current: "home",
      children: [
        LogoSprite(h),
        Hero(h, { links }),
        ProductPreview(h, links),
        Features(h, { links }),
        Production(h),
        Closing(h, { links }),
        QuickstartPopover(h, links),
      ],
    });
  },
});
