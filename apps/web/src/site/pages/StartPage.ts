/** Both integration paths are public. Only the hosted actions need a session. */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { Quickstart } from "../components/Quickstart.ts";
import { startHead } from "../Content.ts";
import { Wrap } from "../components/Layout.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Links } from "../Links.ts";

export const StartPage = Html.component({
  name: "StartPage",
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
    Head.title(startHead.title),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "description", content: startHead.description }),
  ],
  view: (h) => {
    const { links, signUpOpen } = h.props;
    return SiteFrame(h, {
      links,
      signUpOpen,
      current: "start",
      children: Wrap(h, { class: cn("max-w-5xl pb-16") }).children(
        Quickstart(h, links),
      ),
    });
  },
});
