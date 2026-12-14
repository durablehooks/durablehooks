/** Private activity for the example apps. Only the inbox shows captured bodies.
 * Native forms keep every exercise usable without JavaScript. */
import * as Trial from "@durablehooks/api/Sandbox";
import { Address } from "@durablehooks/api/GuestInbox";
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

const path = "/inbox/sandbox";
const exercise = (
  s: Trial.State,
  sending: boolean,
): { title: string; note: string; action?: Trial.Action; label?: string } => {
  const billing = Trial.latestBilling(s);
  const sent = s.attempts.some((a) => a.app === "Subscriber");
  if (s.revision >= Trial.maxChanges)
    return {
      title: "Sandbox limit reached",
      note: "You can still review the deliveries below.",
    };
  if (sending)
    return sent
      ? {
          title: "Subscriber received invoice.paid",
          note: "Acme acknowledged your event with HTTP 204. You can review the subscriber before connecting your own endpoint.",
        }
      : s.send >= Trial.limit
        ? {
            title: "Send limit reached",
            note: "Publications and replays share the same allowance.",
          }
        : {
            title: "Send an invoice event",
            note: "Publish invoice.paid to Acme’s example subscriber and see its response.",
            action: "send",
            label: "Publish invoice.paid",
          };
  if (!billing)
    return s.receive >= Trial.limit
      ? {
          title: "Receive limit reached",
          note: "Switch to Send to try an outgoing event.",
        }
      : {
          title: "Recover a failed webhook",
          note: "Send one signed event to Analytics and Billing. Billing will return a 503 on the first attempt.",
          action: "receive",
          label: "Send test webhook",
        };
  if (s.last === "tamper")
    return {
      title: "Tampered event held",
      note: "The signature no longer matches the body. Neither app received this event.",
    };
  if (billing.outcome === "Duplicate ignored" && s.protected)
    return {
      title: "Duplicate ignored",
      note: "Billing recognized the same delivery ID and returned 204 without granting access again.",
    };
  if (s.send >= Trial.limit)
    return {
      title: "Replay limit reached",
      note: "Publications and replays share the same allowance.",
    };
  if (billing.status === 503)
    return {
      title: "One delivery failed",
      note: "Analytics recorded the event. Billing returned a temporary 503. Replay just the failed delivery.",
      action: "replay",
      label: "Replay failed delivery",
    };
  if (!s.protected)
    return Trial.next(s) === "protect"
      ? {
          title: "Access granted again",
          note: "Billing processed the same delivery twice.",
          action: "protect",
          label: "Enable protection",
        }
      : {
          title: "Duplicate protection is off",
          note: "Replay the delivery to see what happens without an ID check.",
          action: "replay",
          label: "Replay delivery",
        };
  return {
    title: "Access granted",
    note: "Billing returned 204. Replay the same delivery ID to check that access is granted only once.",
    action: "replay",
    label: "Test duplicate handling",
  };
};
export const SandboxPage = Html.component({
  name: "SandboxPage",
  props: Schema.Struct({
    sending: Schema.Boolean,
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
    const { sending } = h.props;
    const { title, note, action, label } = exercise(s, sending);
    const billing = Trial.latestBilling(s);
    const attempts = s.attempts
      .filter((a) => (a.app === "Subscriber") === sending)
      .reverse();
    const prompt =
      "Reproduce my webhook issue with synthetic data. If dh sandbox --help is available, run dh sandbox " +
      (sending
        ? "send"
        : s.last === "tamper"
          ? "signature"
          : s.last === "replay"
            ? "duplicates"
            : "check") +
      " --json for an isolated example. Otherwise run npx durablehooks@latest demo --json locally. Then follow https://durablehooks.com/docs/guides/agents.md to test the same condition against my local handler with external effects disabled. Show HTTP results and database changes separately. Never send credentials, project data or real events to the sandbox.";
    const submit = (name: Trial.Action, text: string, primary = false) =>
      h.button
        .attrs({ type: "submit", name: "action", value: name })
        .class(
          buttonVariants(
            primary ? { size: "lg" } : { variant: "outline", size: "sm" },
          ),
        )
        .children(
          primary &&
            (name === "replay"
              ? Icons.Replay(h)
              : name === "send"
                ? Icons.Send(h)
                : null),
          text,
        );
    const tab = (send: boolean) =>
      h.a
        .attrs({
          href: send ? path + "?view=send" : path,
          "aria-current": send === sending ? "page" : undefined,
        })
        .class(
          cn(
            "inline-flex items-center gap-2 border-b-2 px-3 py-3 font-medium no-underline",
            send === sending
              ? "border-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          ),
        )
        .children(
          send ? Icons.ArrowUpRight(h) : Icons.ArrowDownLeft(h),
          send ? "Send" : "Receive",
        );
    const muted = cn("text-sm text-muted-foreground");
    const changes = Trial.maxChanges - s.revision;
    const sends = Trial.limit - s.send;
    const incoming = Trial.limit - s.receive;
    const warning =
      changes <= 5
        ? changes + " changes left"
        : sends <= 5
          ? sends + " sends or replays left"
          : !sending && incoming <= 5
            ? incoming + " incoming events left"
            : "";
    const complete = !action;
    return h.div.children(
      SkipLink(h),
      h.header
        .class(
          cn("flex h-14 items-center gap-3 border-b px-6 text-sm max-sm:px-4"),
        )
        .children(
          h.a
            .attr("href", "/")
            .class(
              cn(
                "flex items-center gap-2 text-base font-semibold tracking-tight no-underline",
              ),
            )
            .children(Orbit(h, 24, true), "Durablehooks"),
          h.span.class(cn("text-muted-foreground")).children("/"),
          "Sandbox",
          h.a
            .attr("href", links.inbox)
            .class(buttonVariants({ variant: "ghost", class: cn("ml-auto") }))
            .children(Icons.Inbox(h), "Inbox"),
        ),
      h.main.attr("id", "main").children(
        Wrap(h, { class: cn("max-w-4xl py-10 max-sm:py-5") }).children(
          h.div
            .class(cn("flex flex-wrap items-center justify-between gap-2"))
            .children(
              h.h1
                .class(cn("text-2xl font-semibold tracking-tight"))
                .children("Webhook sandbox"),
              h.span
                .class(cn("text-xs text-muted-foreground"))
                .children(
                  "Expires at " +
                    new Date(s.expires).toISOString().slice(11, 16) +
                    " UTC",
                ),
            ),
          h.nav
            .attr("aria-label", "Webhook direction")
            .class(cn("mt-4 flex items-center gap-1 border-b text-sm"))
            .children(
              tab(false),
              tab(true),
              h.button
                .attrs({ type: "button", "data-copy": "agent", hidden: "" })
                .class(
                  buttonVariants({
                    variant: "ghost",
                    size: "sm",
                    class: cn("ml-auto text-muted-foreground"),
                  }),
                )
                .children("Try with your agent"),
            ),
          h.p
            .attr("id", "agent")
            .class(cn("my-3 rounded-lg border p-4 text-sm"))
            .children(prompt),
          h.form
            .attrs({
              action: path + "/run" + (sending ? "?view=send" : ""),
              method: "post",
            })
            .class(cn("mt-6 space-y-5"))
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
              problem &&
                h.p
                  .attr("role", "alert")
                  .class(cn("text-sm text-destructive"))
                  .children(problem),
              h.section
                .class(cn("rounded-xl border bg-muted/20 p-6 max-sm:p-4"))
                .children(
                  h.div
                    .class(
                      cn(
                        "mb-4 flex items-center gap-2 font-mono text-xs text-muted-foreground",
                      ),
                    )
                    .children(
                      sending ? Icons.Send(h) : Icons.Split(h),
                      sending ? "invoice.paid" : "polar / subscription.active",
                    ),
                  h.div
                    .class(
                      cn("flex flex-wrap items-center justify-between gap-5"),
                    )
                    .children(
                      h.div
                        .class(cn("min-w-0 flex-1 basis-80 space-y-1"))
                        .children(
                          h.h2
                            .class(cn("text-xl font-semibold tracking-tight"))
                            .children(title),
                          h.p
                            .class(cn(muted, "max-w-md leading-relaxed"))
                            .children(note),
                        ),
                      action && label
                        ? submit(action, label, true)
                        : h.a
                            .attr(
                              "href",
                              signUpOpen ? links.signUp : links.dashboard,
                            )
                            .class(buttonVariants({ size: "lg" }))
                            .children("Keep my setup", Icons.ShortArrow(h)),
                    ),
                  complete &&
                    h.p
                      .class(
                        cn("mt-4 border-t pt-3 text-xs text-muted-foreground"),
                      )
                      .children(
                        "Choose “Keep this URL” in Activity for future requests. ",
                        sending &&
                          attempts.length > 0 &&
                          "Review the subscriber draft before connecting it. ",
                        "Example history expires.",
                      ),
                ),
              attempts.length > 0 &&
                h.section.class(cn("rounded-xl border")).children(
                  h.div
                    .class(
                      cn(
                        "flex flex-wrap items-center justify-between gap-2 px-5 py-4 text-sm",
                      ),
                    )
                    .children(
                      h.h2
                        .class(cn("font-semibold"))
                        .children("Delivery history"),
                      sending
                        ? h.span.children(attempts.length + " received")
                        : h.div
                            .class(
                              cn("flex flex-wrap items-center gap-3 text-xs"),
                            )
                            .children(
                              h.span
                                .class(
                                  cn(
                                    "inline-flex items-center gap-1 text-success",
                                  ),
                                )
                                .children(
                                  Icons.ShieldCheck(h, 15),
                                  s.verified + " verified",
                                ),
                              s.held > 0 && h.span.children(s.held + " held"),
                              h.span
                                .class(cn("font-medium"))
                                .children(
                                  s.grants +
                                    (s.grants === 1
                                      ? " access grant"
                                      : " access grants"),
                                ),
                            ),
                    ),
                  attempts.map((a, i) =>
                    h.div
                      .key(String(attempts.length - i))
                      .class(
                        cn(
                          "flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-5 py-3 text-sm",
                        ),
                      )
                      .children(
                        h.span
                          .class(cn("flex w-24 items-center gap-2 font-medium"))
                          .children(
                            Dot(h, {
                              tone:
                                a.status === 204 ? "success" : "destructive",
                            }),
                            a.app,
                          ),
                        h.code
                          .class(
                            cn(
                              "rounded px-1.5 py-0.5 text-xs font-medium",
                              a.status === 204
                                ? "bg-success/10 text-success"
                                : "bg-destructive/10 text-destructive",
                            ),
                          )
                          .children(String(a.status)),
                        h.span
                          .class(cn("text-muted-foreground"))
                          .children(a.outcome),
                        h.code
                          .attr("aria-label", "Delivery ID")
                          .class(
                            cn(
                              "ml-auto select-all text-xs break-all text-muted-foreground max-sm:w-full",
                            ),
                          )
                          .children(a.id),
                      ),
                  ),
                ),
              changes > 0 &&
                attempts.length > 0 &&
                (complete ||
                  attempts.some((a) => a.outcome === "Duplicate ignored")) &&
                h.details.children(
                  h.summary
                    .class(cn("cursor-pointer text-sm font-medium"))
                    .children("More tests"),
                  h.div
                    .class(cn("mt-3 flex flex-wrap gap-2"))
                    .children(
                      sending &&
                        s.send < Trial.limit &&
                        submit("send", "Publish again"),
                      !sending &&
                        s.receive < Trial.limit &&
                        submit("receive", "Send another event"),
                      !sending &&
                        s.receive < Trial.limit &&
                        submit("tamper", "Tamper with body"),
                      !sending &&
                        billing &&
                        s.send < Trial.limit &&
                        action !== "replay" &&
                        submit("replay", "Replay delivery"),
                      !sending &&
                        action !== "protect" &&
                        submit(
                          s.protected ? "unprotect" : "protect",
                          s.protected
                            ? "Disable protection"
                            : "Enable protection",
                        ),
                      submit("reset", "Reset both examples"),
                    ),
                  h.p
                    .class(cn("mt-2 text-xs text-muted-foreground"))
                    .children(
                      "Reset clears both histories and keeps your remaining allowance.",
                    ),
                ),
              h.div
                .class(
                  cn(
                    "flex flex-wrap justify-between gap-2 text-xs text-muted-foreground",
                  ),
                )
                .children(
                  "Example apps only. No external deliveries.",
                  h.span
                    .class(cn(warning && "font-medium text-destructive"))
                    .children(
                      warning ||
                        (sending
                          ? s.send + " / " + Trial.limit + " sends or replays"
                          : s.receive +
                            " / " +
                            Trial.limit +
                            " incoming · " +
                            s.send +
                            " / " +
                            Trial.limit +
                            " sends or replays"),
                    ),
                ),
            ),
        ),
      ),
    );
  },
});
