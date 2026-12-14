/** Private activity for the example apps. Only the inbox shows captured bodies.
 * Native forms keep every exercise usable without JavaScript. */
import * as Trial from "@durablehooks/api/Sandbox";
import { Address, maxRequests } from "@durablehooks/api/GuestInbox";
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { Orbit } from "#ui/logo";
import { Dot } from "#ui/status";
import { defaults as links } from "../Links.ts";
import { Wrap } from "../components/Layout.ts";
import { SkipLink } from "../components/SiteFrame.ts";

const labels = {
  receive: "Send signed event",
  tamper: "Tamper with body",
  send: "Publish invoice.paid",
  replay: "Replay Billing",
  restore: "Bring Billing online",
  break: "Take Billing offline",
  protect: "Enable protection",
  unprotect: "Disable protection",
  reset: "Reset example",
  status: "Refresh",
};
const guide = (s: Trial.State) => {
  const last = Trial.latestBilling(s);
  if (Trial.next(s) === "reset")
    return [
      "You’ve tried both directions",
      "Billing ignored a duplicate, verification stopped a changed body and Acme received your outgoing event.",
    ];
  if (Trial.next(s) === "protect")
    return [
      "Access granted twice",
      "Both attempts succeeded. Turn protection back on to prevent another grant.",
    ];
  if (s.last === "tamper")
    return [
      "Tampered event held",
      "The signature no longer matches the body. Neither app received this event.",
    ];
  if (s.last === "send")
    return [
      "Subscriber received invoice.paid",
      "Your outgoing event reached the example subscriber. Open Activity below for its delivery ID.",
    ];
  if (s.last === "unprotect" && last && s.online)
    return [
      "Duplicate protection is off",
      "Replay Billing twice and compare the number of access grants.",
    ];
  if (!last)
    return [
      "Try a signed webhook",
      "A customer subscribed. Send subscription.active to Analytics and Billing.",
    ];
  if (!s.online && s.last === "break")
    return [
      "Billing is offline",
      "Bring it back online or send a new event to see how the two apps respond.",
    ];
  if (!s.online)
    return [
      "Billing is offline",
      "Analytics recorded the event. Bring Billing online to recover just its delivery.",
    ];
  if (s.last === "restore" && last.status === 503)
    return [
      "Billing is back online",
      "Replay its delivery. Analytics won’t receive another copy.",
    ];
  if (last.status === 503)
    return ["Ready for replay", "Retry the failed delivery to Billing."];
  if (last.outcome === "Duplicate ignored")
    return [
      "Duplicate ignored",
      "Billing recognized the delivery ID. The replay returned 204 without granting access again.",
    ];
  if (!s.protected)
    return [
      "Billing processed the replay",
      "Without duplicate protection, each successful attempt grants access again.",
    ];
  return [
    "Access granted",
    "Replay Billing again to check that the same subscription can’t grant access twice.",
  ];
};

export const SandboxPage = Html.component({
  name: "SandboxPage",
  props: Schema.Struct({
    url: Schema.String,
    count: Schema.Int,
    state: Trial.State,
    address: Address,
    signUpOpen: Schema.Boolean,
    problem: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [
    Head.title("Sandbox · Durablehooks"),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "robots", content: "noindex, nofollow" }),
  ],
  view: (h) => {
    const { state: s, address, signUpOpen, problem } = h.props;
    const suggested = Trial.next(s);
    const action = (name: Trial.Action) => {
      const disabled =
        s.revision >= Trial.maxChanges ||
        ((name === "receive" || name === "tamper") &&
          s.receive >= Trial.limit) ||
        ((name === "send" || name === "replay") && s.send >= Trial.limit) ||
        (name === "replay" && !s.attempts.some((a) => a.app === "Billing"));
      return h.button
        .attrs({
          type: "submit",
          name: "action",
          value: name,
          disabled: disabled ? "" : undefined,
          "data-disabled": disabled ? "" : undefined,
        })
        .class(
          buttonVariants({
            variant:
              name === suggested
                ? "default"
                : name === "reset"
                  ? "ghost"
                  : "outline",
            size: name === "reset" ? "sm" : "default",
          }),
        )
        .children(
          name === "replay"
            ? Icons.Replay(h)
            : name === "receive"
              ? Icons.ArrowDownLeft(h)
              : name === "send"
                ? Icons.Send(h)
                : null,
          labels[name],
        );
    };
    const [title, note] =
      s.revision >= Trial.maxChanges ||
      s.receive >= Trial.limit ||
      s.send >= Trial.limit
        ? [
            "Sandbox limit reached",
            "Reset keeps the same allowance. You can still inspect the results and keep your test URL.",
          ]
        : guide(s);
    const muted = cn("text-sm text-muted-foreground");
    const panel = cn("min-w-0 rounded-xl border bg-background");
    const attempts = [...s.attempts].reverse();
    const row = (app: string, online: boolean, count: string) =>
      h.div
        .class(
          cn("flex flex-wrap items-center gap-2 border-t px-5 py-3 text-sm"),
        )
        .children(
          Dot(h, { tone: online ? "success" : "destructive" }),
          h.strong.class(cn("font-medium")).children(app),
          h.span
            .class(cn("text-muted-foreground"))
            .children(online ? "Online" : "Offline"),
          h.span.class(cn("ml-auto font-mono text-xs")).children(count),
        );
    return h.div.children(
      SkipLink(h),
      h.header
        .class(cn("flex h-14 items-center gap-3 border-b px-6 max-sm:px-4"))
        .children(
          h.a
            .attr("href", "/")
            .class(
              cn(
                "flex items-center gap-2 font-semibold tracking-tight no-underline",
              ),
            )
            .children(Orbit(h, 24, true), "Durablehooks"),
          h.span.class(cn("text-muted-foreground max-sm:hidden")).children("/"),
          h.span.class(cn("text-sm max-sm:hidden")).children("Sandbox"),
          h.a
            .attr("href", links.inbox)
            .class(buttonVariants({ variant: "ghost", class: cn("ml-auto") }))
            .children(Icons.Inbox(h), "Inbox"),
          h.a
            .attr("href", signUpOpen ? links.signUp : links.dashboard)
            .class(buttonVariants({ variant: "outline" }))
            .children(signUpOpen ? "Keep setup" : "Dashboard"),
        ),
      h.main.attr("id", "main").children(
        Wrap(h, { class: cn("max-w-5xl py-8 max-sm:py-5") }).children(
          h.form
            .attrs({ action: "/inbox/sandbox/run", method: "post" })
            .class(cn("space-y-5"))
            .children(
              h.input.attrs({
                type: "hidden",
                name: "address",
                value: address,
              }),
              h.input.attrs({
                type: "hidden",
                name: "revision",
                value: String(s.revision),
              }),
              h.div
                .class(cn("flex flex-wrap items-center justify-between gap-2"))
                .children(
                  h.h1
                    .class(cn("text-2xl font-semibold tracking-tight"))
                    .children("Sandbox"),
                  h.div
                    .class(
                      cn(
                        "flex items-center gap-3 text-xs text-muted-foreground",
                      ),
                    )
                    .children(
                      "Expires at " +
                        new Date(s.expires).toISOString().slice(11, 16) +
                        " UTC",
                      suggested !== "reset" && action("reset"),
                    ),
                ),
              problem &&
                h.p
                  .attr("role", "alert")
                  .class(cn("text-sm text-destructive"))
                  .children(problem),
              h.section
                .class(
                  cn(
                    "flex flex-wrap items-center gap-4 rounded-xl border bg-muted/30 p-5",
                  ),
                )
                .children(
                  h.div
                    .class(
                      cn(
                        "flex size-10 items-center justify-center rounded-lg border bg-background text-link max-sm:hidden",
                      ),
                    )
                    .children(Icons.Split(h, 21)),
                  h.div
                    .class(cn("min-w-0 flex-1 basis-64"))
                    .children(
                      h.h2.class(cn("font-semibold")).children(title),
                      h.p.class(muted).children(note),
                    ),
                  suggested !== "status" && action(suggested),
                ),
              h.div.class(cn("grid items-start gap-5 md:grid-cols-5")).children(
                h.div
                  .class(cn("grid min-w-0 gap-5 md:col-span-3"))
                  .children(
                    h.section
                      .class(panel)
                      .children(
                        h.div
                          .class(cn("space-y-3 p-5"))
                          .children(
                            h.h2
                              .class(
                                cn("flex items-center gap-2 font-semibold"),
                              )
                              .children(
                                Icons.ArrowDownLeft(h),
                                "Receive",
                                h.span
                                  .class(
                                    cn(
                                      "ml-auto font-mono text-xs font-normal text-muted-foreground",
                                    ),
                                  )
                                  .children(s.receive + " / " + Trial.limit),
                              ),
                            h.p
                              .class(cn("font-mono text-sm break-all"))
                              .children("polar / subscription.active"),
                            h.div
                              .class(cn("flex flex-wrap gap-2"))
                              .children(
                                suggested !== "receive" && action("receive"),
                                suggested !== "tamper" && action("tamper"),
                              ),
                          ),
                        row(
                          "Analytics",
                          true,
                          s.attempts.filter((a) => a.app === "Analytics")
                            .length + " recorded",
                        ),
                        row(
                          "Billing",
                          s.online,
                          s.grants +
                            (s.grants === 1
                              ? " access grant"
                              : " access grants"),
                        ),
                        h.div
                          .class(cn("flex flex-wrap gap-2 px-5 pb-4"))
                          .children(
                            suggested !== "restore" &&
                              action(s.online ? "break" : "restore"),
                            suggested !== "replay" && action("replay"),
                          ),
                        h.div
                          .class(
                            cn(
                              "flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-sm",
                            ),
                          )
                          .children(
                            "Duplicate protection " +
                              (s.protected ? "on" : "off"),
                            suggested !== "protect" &&
                              action(s.protected ? "unprotect" : "protect"),
                          ),
                      ),
                    h.section
                      .class(panel)
                      .children(
                        h.div
                          .class(cn("space-y-3 p-5"))
                          .children(
                            h.h2
                              .class(
                                cn("flex items-center gap-2 font-semibold"),
                              )
                              .children(
                                Icons.ArrowUpRight(h),
                                "Send",
                                h.span
                                  .class(
                                    cn(
                                      "ml-auto font-mono text-xs font-normal text-muted-foreground",
                                    ),
                                  )
                                  .children(s.send + " / " + Trial.limit),
                              ),
                            h.p
                              .class(muted)
                              .children(
                                "Publish to Acme’s example subscriber. Replays also use this allowance.",
                              ),
                            suggested !== "send" && action("send"),
                          ),
                        row(
                          "Subscriber",
                          true,
                          s.attempts.filter((a) => a.app === "Subscriber")
                            .length + " received",
                        ),
                      ),
                  ),
                h.div.class(cn("grid min-w-0 gap-5 md:col-span-2")).children(
                  h.section.class(cn(panel, "max-h-96 overflow-auto")).children(
                    h.h2
                      .class(cn("flex items-center gap-2 p-5 font-semibold"))
                      .children(Icons.History(h), "Activity"),
                    s.verified > 0 &&
                      h.p
                        .class(
                          cn(
                            "flex items-center gap-2 border-t px-5 py-3 text-sm text-success",
                          ),
                        )
                        .children(
                          Icons.ShieldCheck(h),
                          "Verified · " + s.verified + " signed",
                        ),
                    s.held > 0 &&
                      h.p
                        .class(cn("border-t px-5 py-3 text-sm"))
                        .children(
                          "Held · " +
                            s.held +
                            (s.held === 1
                              ? " signature mismatch"
                              : " signature mismatches"),
                        ),
                    attempts.length === 0 &&
                      h.p
                        .class(
                          cn(
                            "border-t px-5 py-8 text-sm text-muted-foreground",
                          ),
                        )
                        .children(
                          "Delivery attempts will appear here. Expand one to compare delivery IDs.",
                        ),
                    attempts.map((a, i) =>
                      h.details
                        .key(String(s.attempts.length - i))
                        .class(cn("border-t px-5 py-3 text-sm"))
                        .children(
                          h.summary.class(cn("cursor-pointer")).children(
                            h.span
                              .class(
                                cn(
                                  "inline-flex items-center gap-2 font-medium",
                                ),
                              )
                              .children(
                                Dot(h, {
                                  tone:
                                    a.status === 204
                                      ? "success"
                                      : "destructive",
                                }),
                                a.app,
                                " · ",
                                String(a.status),
                              ),
                            h.span
                              .class(cn("block pl-4 text-muted-foreground"))
                              .children(a.outcome),
                          ),
                          h.p
                            .class(cn("mt-2 text-xs text-muted-foreground"))
                            .children("Delivery ID"),
                          h.code
                            .class(cn("select-all text-xs break-all"))
                            .children(a.id),
                        ),
                    ),
                  ),
                  h.section.class(cn(panel, "space-y-2 p-5")).children(
                    h.h2
                      .class(cn("flex items-center gap-2 font-semibold"))
                      .children(Icons.Braces(h), "Try with an agent"),
                    h.p
                      .class(muted)
                      .children(
                        "Compare this example with your own handler in a local test.",
                      ),
                    h.details.children(
                      h.summary
                        .class(
                          cn("cursor-pointer text-sm font-medium text-link"),
                        )
                        .children("Agent prompt"),
                      h.p
                        .attr("id", "agent")
                        .class(cn("mt-2 text-sm"))
                        .children(
                          "Reproduce my webhook issue with synthetic data. If dh sandbox --help is available, run dh sandbox " +
                            (s.last === "send"
                              ? "send"
                              : s.last === "tamper"
                                ? "signature"
                                : s.last === "replay"
                                  ? "duplicates"
                                  : "check") +
                            " --json for an isolated example. Otherwise run npx durablehooks@latest demo --json locally. Then follow https://durablehooks.com/docs/guides/agents.md to test the same condition against my local handler with external effects disabled. Show HTTP results and database changes separately. Never send credentials, project data or real events to the sandbox.",
                        ),
                    ),
                    h.button
                      .attrs({
                        type: "button",
                        "data-copy": "agent",
                        hidden: "",
                      })
                      .class(buttonVariants({ variant: "outline", size: "sm" }))
                      .children("Copy agent prompt"),
                  ),
                ),
              ),
              h.details.class(cn("rounded-xl border p-4")).children(
                h.summary
                  .class(cn("cursor-pointer text-sm font-medium"))
                  .children(
                    "Your test URL · " +
                      h.props.count +
                      " / " +
                      maxRequests +
                      " requests",
                  ),
                h.p
                  .class(cn("my-2 text-sm text-muted-foreground"))
                  .children(
                    "Use test data only. Anyone with this URL can post. Sign in and choose “Keep this URL” in Activity to keep receiving future requests. If you tried Send, review the subscriber draft in Activity. Examples and history expire.",
                  ),
                h.code
                  .attr("id", "capture")
                  .class(cn("block select-all text-xs break-all"))
                  .children(h.props.url),
                h.button
                  .attrs({ type: "button", "data-copy": "capture", hidden: "" })
                  .class(
                    buttonVariants({
                      variant: "outline",
                      size: "sm",
                      class: cn("mt-3"),
                    }),
                  )
                  .children("Copy URL"),
              ),
              h.div
                .class(
                  cn(
                    "flex flex-wrap items-start justify-between gap-4 border-t pt-5",
                  ),
                )
                .children(
                  h.p
                    .class(cn("max-w-lg text-sm text-muted-foreground"))
                    .children(
                      "Example apps run inside Durablehooks. No external sends. Reset keeps your remaining allowance.",
                    ),
                  h.a
                    .attr("href", links.inbox)
                    .class(buttonVariants({ variant: "outline" }))
                    .children(
                      "Receive a real test webhook",
                      Icons.ShortArrow(h),
                    ),
                ),
            ),
        ),
      ),
    );
  },
});
