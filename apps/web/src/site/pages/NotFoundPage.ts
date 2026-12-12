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
import { notFound } from "../Content.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Links } from "../Links.ts";
import { cn } from "#lib/cn";

export const NotFoundPage = Html.component({
  name: "NotFoundPage",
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
    Head.title(notFound.title),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "description", content: notFound.description }),
  ],
  view: (h) => {
    const { links, signUpOpen } = h.props;
    return SiteFrame(h, {
      links,
      signUpOpen,
      children: Wrap(h).children(
        PageHead(h, { class: cn("pb-30") }).children(
          Kicker(h).children(notFound.kicker),
          PageTitle(h).children(notFound.heading),
          Lede(h).children(notFound.description),
          Actions(h, { class: cn("mt-6") }).children(
            h.a
              .attr("href", links[notFound.home.link])
              .class(buttonVariants({ size: "lg", class: cn("text-base") }))
              .children(notFound.home.label),
          ),
        ),
      ),
    });
  },
});
