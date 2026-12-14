/** The private inbox is rendered once per read, outside the public page
 * cache. Optional analytics report only empty or populated status. */
import { Inbox, maxRequests, requestCount } from "@durablehooks/api/GuestInbox";
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { ToolAgent } from "../components/ToolAgent.ts";
import { BodyExport } from "../components/BodyExport.ts";
import { Kicker, PageHead, PageTitle, Wrap } from "../components/Layout.ts";
import { testUrlLabel } from "../Content.ts";
import { SiteFrame } from "../components/SiteFrame.ts";
import { defaults as links } from "../Links.ts";

export const InboxPage = Html.component({
  name: "InboxPage",
  props: Schema.Struct({
    inbox: Schema.NullOr(Inbox),
    signUpOpen: Schema.Boolean,
    problem: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [
    Head.title("Your test inbox · Durablehooks"),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "robots", content: "noindex, nofollow" }),
  ],
  view: (h) => {
    const { inbox, signUpOpen, problem } = h.props;
    const snippet = (id: string, value: string, label: string) =>
      h.div
        .class(
          cn(
            "flex items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3 max-sm:flex-col max-sm:items-start",
          ),
        )
        .children(
          h.code
            .attr("id", id)
            .class(cn("min-w-0 select-all font-mono text-sm break-all"))
            .children(value),
          h.button
            .attrs({ "data-copy": id, hidden: "", type: "button" })
            .class(buttonVariants({ variant: "outline", size: "sm" }))
            .children(label),
        );
    return SiteFrame(h, {
      links,
      signUpOpen,
      children: Wrap(h, { class: cn("max-w-5xl pb-16") }).children(
        PageHead(h).children(
          h.a
            .attr("href", links.tools)
            .class(cn("mb-4 inline-block text-sm text-link"))
            .children("All tools"),
          Kicker(h, { tone: "in" }).children("Request inspector"),
          PageTitle(h).children("Your test inbox"),
          h.p
            .class(cn("mt-3 text-muted-foreground"))
            .children(
              inbox
                ? "Copy this URL into the webhook settings of the service you’re testing. Send a test event there and it will appear below."
                : problem,
            ),
        ),
        inbox
          ? h.div.class(cn("grid min-w-0 gap-5")).children(
              snippet("capture", inbox.url, "Copy URL"),
              h.a
                .attr("href", "/inbox/workspace")
                .class(cn("text-sm font-medium text-link hover:underline"))
                .children("Open workspace →"),
              h.p
                .class(cn("text-sm text-muted-foreground"))
                .children(
                  "Only this browser can view these webhooks. This inbox expires at ",
                  new Date(inbox.expires).toISOString().slice(11, 19),
                  " UTC. Use test data only, up to 32 KiB per webhook.",
                ),
              h.details.children(
                h.summary
                  .class(cn("cursor-pointer text-sm font-medium text-link"))
                  .children("Try it from your terminal"),
                h.div
                  .class(cn("mt-3"))
                  .children(
                    snippet(
                      "curl",
                      `curl -X POST '${inbox.url}' -H 'Content-Type: application/json' -d '{"type":"order.shipped","order_id":"test_42"}'`,
                      "Copy command",
                    ),
                  ),
              ),
              h.section
                .class(cn("mt-3 overflow-hidden rounded-xl border"))
                .children(
                  h.div
                    .class(
                      cn(
                        "flex items-center justify-between border-b px-4 py-3",
                      ),
                    )
                    .children(
                      h.h2
                        .class(cn("font-medium"))
                        .children(
                          "Webhooks · " +
                            requestCount(inbox.requests) +
                            " / " +
                            maxRequests,
                        ),
                      h.a
                        .attr("href", links.inbox)
                        .class(
                          buttonVariants({ variant: "outline", size: "sm" }),
                        )
                        .children("Refresh"),
                    ),
                  inbox.requests.length === 0
                    ? h.p
                        .attr("id", "waiting")
                        .class(
                          cn("py-12 text-center text-sm text-muted-foreground"),
                        )
                        .children("Waiting for your first webhook")
                    : h.div.class(cn("grid min-w-0 md:grid-cols-3")).children(
                        h.div
                          .attrs({ id: "request-list", hidden: "" })
                          .class(
                            cn(
                              "max-h-40 overflow-y-auto border-b md:max-h-96 md:border-r md:border-b-0",
                            ),
                          )
                          .children(
                            inbox.requests.map((row, index) =>
                              h.button
                                .key(String(index))
                                .attrs({
                                  type: "button",
                                  "aria-controls": "request-" + index,
                                  "aria-pressed":
                                    index === 0 ? "true" : "false",
                                })
                                .class(
                                  cn(
                                    "flex w-full flex-col gap-1 border-b p-3 text-left text-xs last:border-0 hover:bg-muted aria-pressed:bg-accent",
                                  ),
                                )
                                .children(
                                  h.span
                                    .class(cn("font-mono"))
                                    .children(
                                      "POST · " +
                                        new Date(row.at)
                                          .toISOString()
                                          .slice(11, 23) +
                                        " UTC",
                                    ),
                                  h.span
                                    .class(
                                      cn("break-all text-muted-foreground"),
                                    )
                                    .children(
                                      row.contentType || "No content type",
                                    ),
                                ),
                            ),
                          ),
                        h.div.class(cn("min-w-0 md:col-span-2")).children(
                          inbox.requests.map((row, index) =>
                            h.details
                              .key(String(row.at) + "-" + index)
                              .attrs({
                                id: "request-" + index,
                                open: index === 0 ? "" : undefined,
                              })
                              .class(cn("border-b last:border-0"))
                              .children(
                                h.summary
                                  .class(
                                    cn(
                                      "cursor-pointer px-4 py-3 font-mono text-xs break-all",
                                    ),
                                  )
                                  .children(
                                    "POST · " +
                                      new Date(row.at)
                                        .toISOString()
                                        .slice(11, 23) +
                                      " UTC · " +
                                      (row.contentType || "No content type"),
                                  ),
                                h.div.class(cn("space-y-3 p-4")).children(
                                  h.div
                                    .class(
                                      cn("flex flex-wrap items-center gap-3"),
                                    )
                                    .children(
                                      h.span
                                        .class(
                                          cn("text-xs text-muted-foreground"),
                                        )
                                        .children(
                                          new TextEncoder().encode(row.body)
                                            .byteLength + " bytes",
                                        ),
                                      h.button
                                        .attrs({
                                          "data-format": String(index),
                                          type: "button",
                                          hidden: "",
                                        })
                                        .class(
                                          buttonVariants({
                                            variant: "outline",
                                            size: "sm",
                                          }),
                                        )
                                        .children("Format JSON"),
                                      h.button
                                        .attrs({
                                          "data-copy": "raw-" + index,
                                          type: "button",
                                          hidden: "",
                                        })
                                        .class(
                                          buttonVariants({
                                            variant: "outline",
                                            size: "sm",
                                          }),
                                        )
                                        .children("Copy raw body"),
                                    ),
                                  h.pre
                                    .attrs({
                                      id: "raw-" + index,
                                      // HTML parsing normalizes CRLF and replaces NUL. Restore these before copying or downloading.
                                      "data-original":
                                        row.body.includes("\r") ||
                                        row.body.includes("\0")
                                          ? encodeURIComponent(row.body)
                                          : undefined,
                                    })
                                    .class(
                                      cn(
                                        "max-h-80 overflow-auto rounded-lg bg-muted p-4 text-sm break-all whitespace-pre-wrap",
                                      ),
                                    )
                                    .children(h.span.children(row.body)),
                                  !row.body &&
                                    h.p
                                      .class(
                                        cn("text-sm text-muted-foreground"),
                                      )
                                      .children("(empty body)"),
                                  h.pre
                                    .attrs({
                                      id: "formatted-" + index,
                                      hidden: "",
                                    })
                                    .class(
                                      cn(
                                        "max-h-80 overflow-auto rounded-lg bg-muted p-4 text-sm break-all whitespace-pre-wrap",
                                      ),
                                    ),
                                  BodyExport(
                                    h,
                                    "raw-" + index,
                                    /^application\/(?:[\w.+-]+\+)?json(?:;|$)/i.test(
                                      row.contentType ?? "",
                                    ),
                                  ),
                                ),
                              ),
                          ),
                        ),
                      ),
                ),
              ToolAgent(h, links, "inspector"),
              h.div
                .class(
                  cn("mt-2 flex flex-wrap items-center justify-between gap-4"),
                )
                .children(
                  h.p
                    .class(cn("max-w-sm text-sm text-muted-foreground"))
                    .children(
                      "Keep this URL after signing in. Choose “Keep this URL” in Activity before the hour ends. Only new webhooks go to your workspace.",
                    ),
                  h.a
                    .attr("href", signUpOpen ? links.signUp : links.dashboard)
                    .class(buttonVariants())
                    .children(
                      signUpOpen ? "Create an account" : "Open dashboard",
                    ),
                ),
            )
          : h.form
              .attrs({ method: "post", action: links.inbox })
              .children(
                h.button
                  .attr("type", "submit")
                  .class(buttonVariants())
                  .children(testUrlLabel),
              ),
      ),
    });
  },
});
