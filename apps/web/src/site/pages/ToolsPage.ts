/** The only submission here creates a temporary inbox. Test inputs live outside that form. */
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
import * as Icons from "#ui/icons";
import {
  ProviderChoices,
  EventChoices,
  TestCases,
} from "../components/EventPicker.ts";
import { ToolAgent } from "../components/ToolAgent.ts";
import { BodyExport } from "../components/BodyExport.ts";
import { toolPages } from "../Content.ts";
import {
  Wrap,
  PageHead,
  PageTitle,
  Lede,
  Actions,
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
    const action = (id: string, text: string, primary = false) =>
      h.button
        .attrs({ id, type: "button", disabled: "" })
        .class(
          buttonVariants({
            variant: primary ? "default" : "outline",
            size: "sm",
          }),
        )
        .children(text);
    const page = toolPages[tool];
    const card = cn("flex min-w-0 flex-col gap-4 rounded-xl border p-6");
    const preview = cn(
      "flex h-32 flex-col justify-center gap-1.5 overflow-hidden rounded-lg border bg-muted p-4 font-mono text-xs",
    );
    const heading = cn("text-xl font-semibold tracking-tight");
    const note = cn("text-sm leading-relaxed text-muted-foreground");
    const directory = () =>
      h.div.class(cn("grid gap-5 md:grid-cols-3")).children(
        h.section
          .attr("id", "request-inspector")
          .class(card)
          .children(
            h.div
              .class(preview)
              .attrs({ "aria-hidden": "true" })
              .children(
                ["12:04:18", "12:03:42", "12:01:09"].map((time) =>
                  h.div
                    .key(time)
                    .class(cn("flex items-center justify-between gap-2"))
                    .children(
                      h.span.class(cn("text-inbound")).children("POST"),
                      h.span.children("/try/…"),
                      h.span.class(cn("text-muted-foreground")).children(time),
                    ),
                ),
              ),
            Icons.Inbox(h, 21),
            h.h2.class(heading).children("Request inspector"),
            h.p
              .class(note)
              .children(
                "Receive up to 20 test requests for one hour. Inspect the raw body or format JSON.",
              ),
            h.p
              .class(cn("text-xs text-muted-foreground"))
              .children(
                "Anyone with the URL can post. Test data only, up to 32 KiB each.",
              ),
            h.form
              .attrs({ action: links.inbox, method: "post" })
              .class(cn("mt-auto"))
              .children(
                h.button
                  .attr("type", "submit")
                  .class(buttonVariants())
                  .children("Get a test URL"),
              ),
          ),
        (["generator", "verifier"] as const).map((kind) => {
          const generate = kind === "generator";
          const target = toolPages[kind];
          return h.section
            .key(kind)
            .attr("id", target.path.slice("/tools/".length))
            .class(card)
            .children(
              h.div
                .class(preview)
                .attrs({ "aria-hidden": "true" })
                .children(
                  generate
                    ? h.pre.children(
                        '{\n  "type": ',
                        h.span
                          .class(cn("text-link"))
                          .children('"invoice.paid"'),
                        ',\n  "livemode": false\n}',
                      )
                    : ["Header", "Signature", "Timestamp"].map((name) =>
                        h.div
                          .key(name)
                          .class(cn("flex items-center gap-2"))
                          .children(
                            h.span
                              .class(cn("text-success"))
                              .children(Icons.Check(h)),
                            name,
                          ),
                      ),
                ),
              generate ? Icons.Braces(h, 21) : Icons.ShieldCheck(h, 21),
              h.h2.class(heading).children(target.label),
              h.p
                .class(note)
                .children(
                  generate
                    ? "Generate a signed Stripe, GitHub or Shopify event and export the body for cURL."
                    : "Check a Stripe, GitHub or Shopify signature and see which step failed.",
                ),
              h.p
                .class(cn("text-xs text-muted-foreground"))
                .children("Runs in your browser."),
              h.a
                .attrs({ href: target.path, "aria-label": target.label })
                .class(
                  buttonVariants({
                    variant: "outline",
                    class: cn("mt-auto self-start"),
                  }),
                )
                .children(
                  generate ? "Generate a payload" : "Check a signature",
                  Icons.Arrow(h),
                ),
            );
        }),
      );
    const generator = tool === "generator";
    const workspace = () =>
      h.div.children(
        h.p
          .attr("id", "tools-help")
          .children(
            "Enable JavaScript to generate sample payloads and check signatures in your browser.",
          ),
        h.section
          .attrs({ id: "local-tools", hidden: "" })
          .class(cn("grid items-start gap-6 md:grid-cols-12"))
          .children(
            ProviderChoices(h),
            EventChoices(h),
            h.div.class(cn("min-w-0 space-y-3 md:col-span-5")).children(
              !generator && TestCases(h),
              Actions(h).children(
                action("generate", "Generate sample", generator),
                action("clear", "Clear"),
              ),
              label("payload", "Raw request body"),
              h.textarea
                .attrs({
                  id: "payload",
                  spellcheck: "false",
                  autocomplete: "off",
                })
                .class(
                  inputVariants({
                    class: cn(
                      "h-64 md:h-96 py-3 font-mono text-xs leading-relaxed",
                    ),
                  }),
                ),
              Actions(h).children(
                action("copy-payload", "Copy payload"),
                action("change", "Change one byte"),
                action("workspace", "Open JSON in Durablehooks"),
              ),
              h.p
                .class(note)
                .children(
                  "Opening a temporary workspace sends the test JSON, provider and event name to Durablehooks. Files, keys and signatures stay here.",
                ),
              BodyExport(h, "payload", true, generator),
              h.details.class(cn("space-y-3 text-sm")).children(
                h.summary
                  .class(cn("cursor-pointer font-medium text-link"))
                  .children("Check a file instead"),
                h.p
                  .class(note)
                  .children(
                    "Pasting can change line endings. For exact bytes, select the original file (up to 1 MiB).",
                  ),
                label("original", "Original body file"),
                h.input
                  .attrs({
                    type: "file",
                    id: "original",
                    autocomplete: "off",
                  })
                  .class(inputVariants()),
                action("use-text", "Use text instead"),
              ),
            ),
            h.div.class(cn("min-w-0 space-y-4 md:col-span-4")).children(
              h.div.class(cn("space-y-3 rounded-xl border p-5")).children(
                generator &&
                  h.h2.class(cn("font-medium")).children("Test signature"),
                label("signature", "Stripe-Signature"),
                h.input
                  .attrs({
                    id: "signature",
                    type: "text",
                    autocomplete: "off",
                    spellcheck: "false",
                  })
                  .class(inputVariants({ class: cn("font-mono") })),
                generator && action("copy-header", "Copy signature value"),
                label("secret", "Test signing secret"),
                h.input
                  .attrs({
                    id: "secret",
                    type: "password",
                    autocomplete: "off",
                  })
                  .class(inputVariants()),
                h.div
                  .attrs({
                    id: "time-fields",
                    hidden: generator ? "" : undefined,
                  })
                  .children(
                    label("arrival", "Arrival time (optional)"),
                    h.input
                      .attrs({
                        id: "arrival",
                        type: "text",
                        placeholder: "Now, or 2026-01-01T12:00:00Z",
                        autocomplete: "off",
                      })
                      .class(inputVariants({ class: cn("mt-2") })),
                  ),
                Actions(h).children(
                  action("verify", "Check signature", !generator),
                  action("sign", "Generate signature", generator),
                ),
                h.p
                  .class(cn("text-xs text-muted-foreground"))
                  .children(
                    "Use test secrets only. These fields stay in this tab.",
                  ),
              ),
              h.div.class(cn("overflow-hidden rounded-xl border")).children(
                h.h2
                  .class(cn("border-b bg-muted px-4 py-3 text-sm font-medium"))
                  .children("Verification result"),
                h.p
                  .attrs({ id: "result", role: "status" })
                  .class(cn("p-4 text-sm font-medium"))
                  .children("Ready to check"),
                (["Header", "Signature", "Timestamp"] as const).map((name) =>
                  h.div
                    .key(name)
                    .attrs({ id: name.toLowerCase() + "-row", hidden: "" })
                    .class(
                      cn(
                        "flex items-center justify-between gap-3 border-t px-4 py-3 text-sm",
                      ),
                    )
                    .children(
                      name,
                      h.span
                        .attr("id", name.toLowerCase() + "-outcome")
                        .class(
                          cn(
                            "text-right text-xs data-[passed=false]:text-destructive data-[passed=true]:text-success",
                          ),
                        ),
                    ),
                ),
              ),
              !generator && action("recheck", "Check at example arrival time"),
              ToolAgent(h, links, "example"),
              h.a
                .attr(
                  "href",
                  generator ? links.localHandler : links.verification,
                )
                .class(cn("inline-block text-sm text-link"))
                .children(
                  generator
                    ? "Test your local handler"
                    : "Verify webhooks in your app",
                ),
            ),
          ),
      );
    return SiteFrame(h, {
      links,
      signUpOpen,
      current: "tools",
      children: Wrap(h, { class: cn("pb-16") }).children(
        tool !== "tester" &&
          h.nav
            .attr("aria-label", "Webhook tools")
            .class(cn("flex flex-wrap gap-5 border-b pt-8 text-sm"))
            .children(
              Object.values(toolPages).map((target) =>
                h.a
                  .key(target.path)
                  .attrs({
                    href: target.path,
                    "aria-current": target === page ? "page" : undefined,
                  })
                  .class(
                    cn(
                      "pb-3 hover:text-foreground",
                      target === page
                        ? "border-b-2 border-foreground font-medium"
                        : "text-muted-foreground",
                    ),
                  )
                  .children(
                    target === toolPages.tester ? "All tools" : target.label,
                  ),
              ),
            ),
        PageHead(h, { class: cn("pt-10 pb-7") }).children(
          PageTitle(h).children(page.heading),
          Lede(h).children(page.lede),
        ),
        tool === "tester" ? directory() : workspace(),
        tool === "tester" && ToolAgent(h, links, "directory"),
      ),
    });
  },
});
