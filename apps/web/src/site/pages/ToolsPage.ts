/** The only submission here creates a temporary inbox. Test inputs live outside that form. */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
import { toolsHead } from "../Content.ts";
import {
  Wrap,
  PageHead,
  PageTitle,
  Lede,
  BandHeading,
} from "../components/Layout.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { Links } from "../Links.ts";

export const ToolsPage = Html.component({
  name: "ToolsPage",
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
    Head.title(toolsHead.title),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "description", content: toolsHead.description }),
  ],
  view: (h) => {
    const { links, signUpOpen } = h.props;
    const label = (id: string, text: string) =>
      h.label
        .attr("for", id)
        .class(cn("block text-sm font-medium"))
        .children(text);
    const action = (id: string, text: string) =>
      h.button
        .attrs({ id, type: "button", disabled: "" })
        .class(buttonVariants({ variant: "outline" }))
        .children(text);
    return SiteFrame(h, {
      links,
      signUpOpen,
      current: "tools",
      children: Wrap(h, { class: cn("max-w-3xl pb-16") }).children(
        PageHead(h).children(
          PageTitle(h).children("Webhook tester"),
          Lede(h).children(
            "Send a test event to a temporary URL and inspect the request. Anyone with the URL can post. Use sample data only.",
          ),
          h.form
            .attrs({ action: links.inbox, method: "post" })
            .class(cn("mt-4"))
            .children(
              h.button
                .attr("type", "submit")
                .class(buttonVariants())
                .children("Get a test URL"),
            ),
        ),
        h.p
          .attr("id", "tools-help")
          .children(
            "Enable JavaScript to generate sample payloads and check signatures in your browser.",
          ),
        h.section
          .attrs({ id: "local-tools", hidden: "" })
          .class(cn("space-y-3 border-t py-8"))
          .children(
            BandHeading(h, { id: "payload-generator" }).children(
              "Webhook payload generator",
            ),
            Lede(h).children(
              "Generate a sample, then change a value to see how it affects the signature. These fields stay in this tab. Use test secrets only.",
            ),
            label("provider", "Example event"),
            h.select
              .attr("id", "provider")
              .class(inputVariants())
              .children(
                h.option.attr("value", "github").children("GitHub · push"),
                h.option
                  .attr("value", "shopify")
                  .children("Shopify · orders/create"),
              ),
            action("generate", "Generate sample"),
            label("payload", "Raw request body"),
            h.textarea
              .attrs({
                id: "payload",
                spellcheck: "false",
                autocomplete: "off",
              })
              .class(inputVariants({ class: cn("h-40 py-2 font-mono") })),
            BandHeading(h, {
              id: "signature-verifier",
              class: cn("pt-6"),
            }).children("Webhook signature verifier"),
            Lede(h).children(
              "Paste the exact UTF-8 text, including spaces. A browser can change line endings. For binary data or CRLF, check the original bytes in your app.",
            ),
            label("secret", "Test signing secret"),
            h.input
              .attrs({ id: "secret", type: "password", autocomplete: "off" })
              .class(inputVariants()),
            label("signature", "X-Hub-Signature-256"),
            h.input
              .attrs({
                id: "signature",
                type: "text",
                autocomplete: "off",
                spellcheck: "false",
              })
              .class(inputVariants({ class: cn("font-mono") })),
            h.div
              .class(cn("flex flex-wrap items-center gap-3"))
              .children(
                action("verify", "Check signature"),
                action("sign", "Generate signature"),
                action("clear", "Clear"),
              ),
            h.p
              .attrs({ id: "result", role: "status" })
              .class(cn("text-sm font-medium"))
              .children(""),
            h.a
              .attr("href", links.guides)
              .class(cn("inline-block underline"))
              .children("Verify webhooks in your app"),
          ),
      ),
    });
  },
});
