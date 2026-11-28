/**
 * The page for any address the site does not have. It is not in the
 * mockup: it uses the pricing page's heading block, in the same header and
 * footer, and offers the way home.
 */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { buttonVariants } from "#ui/button";
import {
  Actions,
  Kicker,
  Lede,
  PageHead,
  PageTitle,
  Wrap,
} from "../components/Layout.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Links } from "../Links.ts";

const description = "There is no page at this address.";

export const NotFoundPage = Html.component({
  name: "NotFoundPage",
  props: Schema.Struct({ links: Links }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [
    Head.title("Page not found · Durablehooks"),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "description", content: description }),
  ],
  view: (h) => {
    const { links } = h.props;
    return SiteFrame(h, {
      links,
      children: Wrap(h).children(
        PageHead(h, { class: "pb-30" }).children(
          Kicker(h).children("404"),
          PageTitle(h).children("Page not found"),
          Lede(h).children(description),
          Actions(h, { class: "mt-6" }).children(
            h.a
              .attr("href", links.home)
              .class(buttonVariants({ size: "lg", class: "text-base" }))
              .children("Back to home"),
          ),
        ),
      ),
    });
  },
});
