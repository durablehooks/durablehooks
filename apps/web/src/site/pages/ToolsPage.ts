/** The only submission here creates a temporary inbox. Test inputs live outside that form. */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
import { toolPages } from "../Content.ts";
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
    tool: Schema.Literals(["tester", "generator", "verifier"]),
    signUpOpen: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props }) => [
    Head.title(toolPages[props.tool].title),
    HtmlHead.lang("en"),
    HtmlHead.meta({
      name: "description",
      content: toolPages[props.tool].description,
    }),
  ],
  view: (h) => {
    const { links, signUpOpen, tool } = h.props;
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
      children: Wrap(h, { class: cn("pb-16") }).children(
        h.nav
          .attr("aria-label", "Webhook tools")
          .class(cn("flex flex-wrap gap-5 border-b pt-8 text-sm"))
          .children(
            Object.values(toolPages).map((page) =>
              h.a
                .key(page.path)
                .attrs({
                  href: page.path,
                  id:
                    tool === "tester" && page !== toolPages.tester
                      ? page.path.slice("/tools/".length)
                      : undefined,
                  "aria-current": page === toolPages[tool] ? "page" : undefined,
                })
                .class(
                  cn(
                    "pb-3 hover:text-foreground",
                    page === toolPages[tool]
                      ? "border-b-2 border-link font-medium"
                      : "text-muted-foreground",
                  ),
                )
                .children(page.label),
            ),
          ),
        PageHead(h).children(
          PageTitle(h).children(toolPages[tool].heading),
          Lede(h).children(toolPages[tool].lede),
          tool === "tester" &&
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
        tool !== "tester" &&
          h.p
            .attr("id", "tools-help")
            .children(
              "Enable JavaScript to generate sample payloads and check signatures in your browser.",
            ),
        tool !== "tester" &&
          h.section
            .attrs({ id: "local-tools", hidden: "" })
            .class(cn("grid items-start gap-6 border-t py-8 md:grid-cols-2"))
            .children(
              h.div
                .class(cn("min-w-0 space-y-3 rounded-xl border p-6"))
                .children(
                  BandHeading(h, { id: "payload-generator" }).children(
                    "Request body",
                  ),
                  Lede(h).children(
                    "Generate a sample, then change a value to see how it affects the signature. These fields stay in this tab. Use test secrets only.",
                  ),
                  label("provider", "Example event"),
                  h.select
                    .attr("id", "provider")
                    .class(inputVariants())
                    .children(
                      h.option
                        .attr("value", "github")
                        .children("GitHub · push"),
                      h.option
                        .attr("value", "shopify")
                        .children("Shopify · orders/create"),
                    ),
                  h.div
                    .class(cn("flex flex-wrap gap-3"))
                    .children(
                      action("generate", "Generate sample"),
                      action("copy-payload", "Copy payload"),
                    ),
                  label("payload", "Raw request body"),
                  h.textarea
                    .attrs({
                      id: "payload",
                      spellcheck: "false",
                      autocomplete: "off",
                    })
                    .class(inputVariants({ class: cn("h-40 py-2 font-mono") })),
                ),
              h.div
                .class(cn("min-w-0 space-y-3 rounded-xl border bg-muted p-6"))
                .children(
                  BandHeading(h, {
                    id: "signature-verifier",
                  }).children("Signature"),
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
      ),
    });
  },
});
