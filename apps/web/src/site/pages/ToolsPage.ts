/** The only submission here creates a temporary inbox. Test inputs live outside that form. */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
import { toolNames, toolPages } from "../Content.ts";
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
    tool: Schema.Literals(toolNames),
    signUpOpen: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props: { tool } }) => [
    Head.title(toolPages[tool].title),
    HtmlHead.lang("en"),
    HtmlHead.meta({
      name: "description",
      content: toolPages[tool].description,
    }),
  ],
  view: (h) => {
    const { links, signUpOpen, tool } = h.props;
    const hub = tool === "tools";
    const inbox = hub || tool === "tester";
    const local = tool !== "tester";
    const page = toolPages[tool];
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
          PageTitle(h).children(page.heading),
          Lede(h).children(page.description),
          hub
            ? BandHeading(h, { id: "tester" }).children("Webhook tester")
            : null,
          inbox
            ? Lede(h).children(
                "Anyone with the URL can post. Use sample data only.",
              )
            : null,
          inbox
            ? h.form
                .attrs({ action: links.inbox, method: "post" })
                .class(cn("mt-4"))
                .children(
                  h.button
                    .attr("type", "submit")
                    .class(buttonVariants())
                    .children("Get a test URL"),
                )
            : null,
        ),
        local
          ? h.p
              .attr("id", "tools-help")
              .children(
                "Enable JavaScript to generate sample payloads and check signatures in your browser.",
              )
          : null,
        local
          ? h.section
              .attrs({ id: "local-tools", hidden: "" })
              .class(cn("space-y-3 border-t py-8"))
              .children(
                hub
                  ? BandHeading(h, { id: "payload-generator" }).children(
                      "Webhook payload generator",
                    )
                  : null,
                hub
                  ? Lede(h).children(
                      "Generate a sample, then change a value to see how it affects the signature. These fields stay in this tab. Use test secrets only.",
                    )
                  : null,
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
                action(
                  "generate",
                  tool === "verifier"
                    ? "Try a signed example"
                    : "Generate sample",
                ),
                label("payload", "Raw request body"),
                h.textarea
                  .attrs({
                    id: "payload",
                    spellcheck: "false",
                    autocomplete: "off",
                  })
                  .class(inputVariants({ class: cn("h-40 py-2 font-mono") })),
                tool === "generator"
                  ? h.div
                      .class(cn("flex gap-3"))
                      .children(
                        action("copy-payload", "Copy payload"),
                        action("clear", "Clear"),
                      )
                  : h.div.class(cn("space-y-3")).children(
                      hub
                        ? BandHeading(h, {
                            id: "signature-verifier",
                            class: cn("pt-6"),
                          }).children("Webhook signature verifier")
                        : null,
                      Lede(h).children(
                        "Paste the exact UTF-8 text, including spaces. A browser can change line endings. For binary data or CRLF, check the original bytes in your app.",
                      ),
                      label("secret", "Test signing secret"),
                      h.input
                        .attrs({
                          id: "secret",
                          type: "password",
                          autocomplete: "off",
                        })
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
                    ),
                h.p
                  .attrs({ id: "result", role: "status" })
                  .class(cn("text-sm font-medium"))
                  .children(""),
                h.a
                  .attr("href", links.guides)
                  .class(cn("inline-block underline"))
                  .children(
                    tool === "generator"
                      ? "Test webhooks in your app"
                      : "Verify webhooks in your app",
                  ),
              )
          : null,
        h.nav
          .attr("aria-label", "More webhook tools")
          .class(cn("flex flex-wrap gap-4 border-t py-6"))
          .children(
            ...toolNames
              .filter((name) => name !== tool)
              .map((name) =>
                h.a
                  .attr("href", links[name])
                  .class(cn("text-sm underline"))
                  .children(toolPages[name].heading),
              ),
          ),
      ),
    });
  },
});
