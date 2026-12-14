/** Private workspace rendered without hydration. The reader stays in an
 * HttpOnly cookie and captured payloads never enter client telemetry. */
import { Address, Capture } from "@durablehooks/api/GuestInbox";
import * as Trial from "@durablehooks/api/Sandbox";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
import { BrandMark } from "#ui/brand";
import { Orbit } from "#ui/logo";
import * as Icons from "#ui/icons";
import { Page, PageHeader } from "#ui/page";
import {
  Shell,
  ShellBar,
  ShellBarSlash,
  ShellBarSpacer,
  ShellBody,
  Sidebar,
  SidebarItem,
  ShellMain,
} from "#ui/sidebar";

export const View = Schema.Literals([
  "activity",
  "receive",
  "send",
  "connections",
  "agent",
]);
const titles = {
  stripe: "Stripe",
  github: "GitHub",
  shopify: "Shopify",
  polar: "Polar",
};
const names = {
  activity: "Activity",
  receive: "Receive",
  send: "Send",
  connections: "Connections",
  agent: "CLI & agents",
};
export const WorkspacePage = Html.component({
  name: "WorkspacePage",
  props: Schema.Struct({
    state: Trial.State,
    address: Address,
    url: Schema.String,
    environment: Schema.NullOr(EnvironmentId),
    view: View,
    requests: Schema.Array(Capture),
    signUpOpen: Schema.Boolean,
    problem: Schema.String,
    now: Schema.Number,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props }) => [
    Head.title(names[props.view] + " · Durablehooks"),
    HtmlHead.lang("en"),
    HtmlHead.meta({ name: "robots", content: "noindex, nofollow" }),
  ],
  view: (h) => {
    const {
      state: s,
      address,
      url,
      environment,
      view,
      requests,
      signUpOpen,
      problem,
      now,
    } = h.props;
    const c = s.config;
    const path = "/inbox/workspace";
    const query = (v: typeof View.Type) =>
      "?view=" + v + (environment ? "&environment=" + environment : "");
    const link = (v: typeof View.Type) => path + query(v);
    const nav = (
      v: typeof View.Type,
      icon: ReturnType<typeof Icons.Send<never>>,
    ) =>
      SidebarItem(h, {
        label: names[v],
        icon,
        href: link(v),
        current: v === view,
        class: cn("shrink-0 text-sm"),
      });
    const muted = cn("text-sm text-muted-foreground");
    const card = cn("min-w-0 rounded-xl border");
    const panel = cn(card, "space-y-4 p-5");
    const label = cn("block text-sm font-medium");
    const submit = (action: Trial.Action, text: string, secondary = false) => {
      const disabled =
        s.revision >= Trial.maxChanges ||
        ((action === "send" || action === "replay") && s.send >= Trial.limit) ||
        ((action === "receive" || action === "tamper") &&
          s.receive >= Trial.limit);
      return h.button
        .attrs({
          name: "action",
          value: action,
          type: "submit",
          disabled: disabled ? "" : undefined,
          "data-disabled": disabled ? "" : undefined,
        })
        .class(
          buttonVariants({
            variant: secondary ? "outline" : "default",
            size: secondary ? "sm" : "default",
          }),
        )
        .children(
          action === "replay"
            ? Icons.Replay(h)
            : action === "send" || action === "receive"
              ? Icons.Send(h)
              : null,
          text,
        );
    };
    const copy = (id: string, text: string) =>
      h.button
        .attrs({ type: "button", "data-copy": id, hidden: "" })
        .class(buttonVariants({ size: "sm", variant: "outline" }))
        .children(text);
    const hidden = (name: string, value: string) =>
      h.input.attrs({ type: "hidden", name, value });
    const sending = view === "send";
    const editing = sending || view === "activity";
    const form = (v: typeof View.Type, editor = false, route = false) =>
      h.div.class(cn("min-w-0 space-y-4")).forward((children) =>
        h.form
          .attrs({
            id: editor ? "workspace-editor" : undefined,
            method: "post",
            action: path + "/run" + query(v),
          })
          .class(cn("min-w-0 space-y-4"))
          .children(
            hidden("address", address),
            hidden("revision", String(s.revision)),
            hidden("provider", c.provider),
            hidden("event", c.event),
            !route && hidden("route", c.route),
            (!editor || sending) && hidden("body", c.body),
            (!editor || !sending) && hidden("outgoing", c.outgoing),
            children,
          ),
      );
    const last = Trial.latestBilling(s);
    const placeholder = (text: string) => h.p.class(muted).children(text);
    const provider = (p: typeof Trial.Provider.Type) =>
      h.a
        .key(p)
        .attrs({
          href: link("activity") + "&provider=" + p,
          "aria-current": p === c.provider ? "true" : undefined,
        })
        .class(
          cn(
            "flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-medium no-underline hover:bg-muted",
            p === c.provider && "border-link bg-link/5 text-link",
          ),
        )
        .children(
          BrandMark(h, { name: p, title: titles[p], size: "sm" }),
          titles[p],
        );
    const capture = h.div
      .class(
        cn(
          "mb-5 flex min-w-0 flex-wrap items-center gap-3 rounded-lg border px-4 py-3",
        ),
      )
      .children(
        h.span
          .class(cn("flex items-center gap-2 text-sm font-medium"))
          .children(
            Icons.Webhook(h),
            environment ? "Incoming URL" : "Test URL",
          ),
        h.code.attrs({ id: "capture", hidden: "" }).children(url),
        h.code
          .class(
            cn(
              "min-w-0 flex-1 basis-44 select-all truncate text-xs text-muted-foreground",
            ),
          )
          .children(url.slice(0, -43) + "…" + url.slice(-6)),
        copy("capture", "Copy URL"),
      );
    const history = h.section.class(card).children(
      h.div
        .class(
          cn("flex flex-wrap items-center justify-between gap-2 px-4 py-3.5"),
        )
        .children(
          h.h2.class(label).children("Deliveries"),
          last &&
            h.span
              .class(cn("text-xs text-muted-foreground"))
              .children(
                s.grants +
                  (s.grants === 1 ? " access grant" : " access grants"),
              ),
        ),
      s.held > 0 &&
        h.p
          .class(cn("border-t px-4 py-3 text-sm text-destructive"))
          .children(s.held + " held · Signature mismatch"),
      s.verified > 0 &&
        h.p
          .class(
            cn(
              "flex items-center gap-1.5 border-t px-4 py-2.5 text-xs text-success",
            ),
          )
          .children(Icons.ShieldCheck(h), s.verified + " verified"),
      [...s.attempts].reverse().map((a, i) =>
        h.div
          .key(String(i))
          .class(
            cn("flex flex-wrap items-center gap-2 border-t px-4 py-3 text-sm"),
          )
          .children(
            h.code
              .class(
                cn(
                  "rounded px-1.5 py-0.5 text-xs",
                  a.status === 204
                    ? "bg-success/10 text-success"
                    : "bg-destructive/10 text-destructive",
                ),
              )
              .children(String(a.status)),
            h.strong.class(cn("font-medium")).children(a.app),
            h.span
              .class(cn("text-xs text-muted-foreground"))
              .children(a.outcome),
            h.div
              .class(cn("w-full space-y-1 text-xs text-muted-foreground"))
              .children(
                h.p.children(a.source + " / " + a.event),
                h.code.class(cn("select-all break-all")).children(a.id),
              ),
            a.app === "Billing" &&
              a === last &&
              form("activity").children(
                submit(
                  "replay",
                  a.status === 503
                    ? "Replay failed delivery"
                    : "Replay delivery",
                  true,
                ),
              ),
          ),
      ),
    );
    const events = Fixtures.forProvider(c.provider);
    const editor = h.section.class(panel).children(
      form(view, true).children(
        h.h2
          .class(cn("font-semibold tracking-tight"))
          .children(sending ? "Publish to Acme" : "Test an incoming webhook"),
        !sending &&
          h.div
            .class(cn("grid grid-cols-2 gap-2 sm:grid-cols-4"))
            .children(Trial.Provider.literals.map(provider)),
        sending
          ? placeholder("invoice.paid → Acme · Example subscriber")
          : h.div.class(cn("space-y-2")).children(
              h.label.attr("for", "event").class(label).children("Event"),
              h.select
                .attrs({
                  id: "event",
                  "data-base":
                    link("activity") + "&provider=" + c.provider + "&event=",
                })
                .class(inputVariants({ class: cn("w-full") }))
                .children(
                  events.map((f) =>
                    h.option
                      .key(f.event)
                      .attrs({
                        value: f.event,
                        selected: f.event === c.event ? "" : undefined,
                      })
                      .children(f.event),
                  ),
                ),
            ),
        h.div.class(cn("space-y-2")).children(
          h.label.attr("for", "payload").class(label).children("JSON payload"),
          h.textarea
            .attrs({
              id: "payload",
              name: sending ? "outgoing" : "body",
              spellcheck: "false",
              autocomplete: "off",
              maxlength: "8192",
            })
            .class(
              cn(
                "block h-56 w-full resize-y rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5 outline-offset-2",
              ),
            )
            .value(sending ? c.outgoing : c.body),
        ),
        h.div
          .class(cn("flex flex-wrap items-center gap-2"))
          .children(
            sending
              ? submit("send", "Publish invoice.paid")
              : submit("receive", "Send test webhook"),
            !sending && submit("tamper", "Test invalid signature", true),
          ),
        h.p
          .class(cn("text-xs text-muted-foreground"))
          .children(
            sending
              ? "Only the example subscriber receives this data."
              : "Test data only. Signed by Durablehooks and delivered to " +
                  (c.route === "both"
                    ? "Analytics and Billing"
                    : c.route === "billing"
                      ? "Billing"
                      : "Analytics") +
                  (c.route !== "analytics" && !last
                    ? ". Billing returns 503 on the first attempt."
                    : "."),
          ),
      ),
    );
    const inbox = h.section.class(cn("space-y-3")).children(
      h.div.class(cn("flex items-center justify-between gap-2")).children(
        h.h2.class(label).children("Incoming requests · " + requests.length),
        h.a
          .attr("href", link("receive"))
          .class(buttonVariants({ variant: "ghost", size: "sm" }))
          .children(Icons.Refresh(h), "Refresh"),
      ),
      requests.length === 0 &&
        h.div.class(panel).children(
          h.h3.class(label).children("Send a POST to your test URL"),
          placeholder(
            "Use test data only. Anyone with the URL can post. Captures are unverified and expire with the workspace.",
          ),
          h.pre
            .attr("id", "curl")
            .class(
              cn(
                "rounded-lg bg-muted p-3 text-xs break-all whitespace-pre-wrap",
              ),
            )
            .children(
              "curl -H 'Content-Type: application/json' -d '{\"order\":42}' '" +
                url +
                "'",
            ),
          copy("curl", "Copy cURL"),
        ),
      requests.map((r, i) =>
        h.article
          .key(String(i))
          .class(panel)
          .children(
            h.div
              .class(cn("flex flex-wrap items-center gap-3 text-sm"))
              .children(
                h.strong.class(cn("text-success")).children("POST"),
                new Date(r.at).toISOString(),
                copy("request-" + i, "Copy body"),
                Schema.is(Trial.Config.fields.body)(r.body) &&
                  h.a
                    .attr(
                      "href",
                      link("activity") + "&capture=" + (requests.length - i),
                    )
                    .class(buttonVariants({ size: "sm" }))
                    .children("Test this JSON"),
              ),
            h.code
              .class(cn("block text-xs break-all text-muted-foreground"))
              .children("Content-Type: " + r.contentType),
            h.pre
              .attr("id", "request-" + i)
              .class(
                cn(
                  "max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap",
                ),
              )
              .children(r.body),
          ),
      ),
    );
    const routes = h.section.class(cn(panel, "max-w-xl")).children(
      h.h2.class(label).children("Test destinations"),
      form("connections", false, true).children(
        h.div.class(cn("space-y-2")).children(
          Trial.Route.literals.map((r) =>
            h.label
              .key(r)
              .class(
                cn(
                  "flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm",
                ),
              )
              .children(
                h.input.attrs({
                  type: "radio",
                  name: "route",
                  value: r,
                  checked: c.route === r ? "" : undefined,
                }),
                r === "both"
                  ? "Analytics and Billing"
                  : r === "billing"
                    ? "Billing only"
                    : "Analytics only",
              ),
          ),
        ),
        submit("configure", "Save routing"),
      ),
      form("connections").children(
        h.div
          .class(
            cn(
              "flex flex-wrap items-center justify-between gap-2 border-t pt-4",
            ),
          )
          .children(
            "Duplicate protection " + (s.protected ? "on" : "off"),
            submit(
              s.protected ? "unprotect" : "protect",
              s.protected ? "Disable protection" : "Enable protection",
              true,
            ),
          ),
      ),
      placeholder(
        "These routes only affect test events. Live endpoints require a signed-in workspace.",
      ),
    );
    const agent = h.section.class(cn(panel, "max-w-2xl")).children(
      h.h2.class(label).children("Run the same test from your terminal"),
      placeholder(
        "Run this in your own terminal. Pairing replaces this browser’s temporary workspace with the CLI workspace, including private captures. The code works once for five minutes.",
      ),
      h.code
        .class(cn("block rounded-md bg-muted p-3 text-sm"))
        .children("dh sandbox pair"),
      h.form
        .attrs({ method: "post", action: "/inbox/pair" })
        .class(cn("flex gap-2"))
        .children(
          h.input
            .attrs({
              name: "code",
              type: "password",
              "aria-label": "Pairing code",
              autocomplete: "off",
              required: "",
            })
            .class(inputVariants()),
          h.button
            .attr("type", "submit")
            .class(buttonVariants())
            .children("Open CLI workspace"),
        ),
      h.p
        .attr("id", "agent")
        .class(muted)
        .children(
          "Use dh sandbox receive --json to test a signed event, dh sandbox replay --json to retry Billing and dh sandbox status --json to report results. Use dh sandbox pair interactively for a browser handoff. Never share the pairing code, credentials or private inputs.",
        ),
      copy("agent", "Copy agent prompt"),
    );
    return Shell(h).children(
      h.a
        .attr("href", "#main")
        .class(cn("sr-only focus:not-sr-only"))
        .children("Skip to content"),
      ShellBar(h).children(
        h.a.attr("href", "/").children(Orbit(h, 24, true)),
        ShellBarSlash(h),
        h.span
          .class(cn("text-sm font-medium"))
          .children(environment ? "Test workspace" : "Temporary workspace"),
        ShellBarSpacer(h),
        environment
          ? h.a
              .attr("href", "/app/env/" + environment + "/requests")
              .class(buttonVariants({ variant: "outline", size: "sm" }))
              .children("Back to Activity")
          : h.span
              .class(cn("text-xs text-muted-foreground"))
              .children(
                Math.max(0, Math.ceil((s.expires - now) / 60000)) + "m left",
              ),
        !environment &&
          (editing && s.revision < Trial.maxChanges
            ? h.button
                .attrs({
                  form: "workspace-editor",
                  formaction: path + "/run" + query(view) + "&save=1",
                  name: "action",
                  value: "configure",
                  type: "submit",
                })
                .class(buttonVariants({ size: "sm" }))
                .children("Save workspace")
            : h.a
                .attr("href", signUpOpen ? "/app/sign-up" : "/app")
                .class(buttonVariants({ size: "sm" }))
                .children("Save workspace")),
      ),
      ShellBody(h).children(
        Sidebar(h).children(
          h.nav
            .attr("aria-label", "Workspace")
            .class(
              cn("flex gap-1 overflow-x-auto p-3 text-sm md:flex-col md:pt-5"),
            )
            .children(
              nav("activity", Icons.History(h)),
              environment
                ? h.a
                    .attr("href", "/app/env/" + environment + "/requests")
                    .class(cn("px-2 py-1"))
                    .children("Live requests")
                : nav("receive", Icons.Inbox(h)),
              nav("send", Icons.Send(h)),
              nav("connections", Icons.Split(h)),
              !environment && nav("agent", Icons.Terminal(h)),
            ),
        ),
        ShellMain(h)
          .attr("id", "main")
          .children(
            Page(h, { width: "full" }).children(
              PageHeader(h, {
                title: names[view],
                actions: editing
                  ? h.span
                      .class(cn("text-xs text-muted-foreground"))
                      .children(
                        s.receive +
                          "/25 incoming · " +
                          s.send +
                          "/25 sends or replays",
                      )
                  : null,
              }),
              problem &&
                h.p
                  .attr("role", "alert")
                  .class(cn("mb-4 text-sm text-destructive"))
                  .children(problem),
              s.last === "configure" &&
                view === "connections" &&
                h.p
                  .attr("role", "status")
                  .class(cn("mb-4 text-sm text-success"))
                  .children("Routing saved"),
              !environment &&
                (view === "receive" || view === "activity") &&
                capture,
              view === "receive"
                ? inbox
                : view === "connections"
                  ? routes
                  : view === "agent"
                    ? agent
                    : h.div
                        .class(cn("grid items-start gap-5 lg:grid-cols-2"))
                        .children(
                          editor,
                          h.div.class(cn("min-w-0 space-y-4")).children(
                            !environment &&
                              requests.length > 0 &&
                              h.a
                                .attr("href", link("receive"))
                                .class(
                                  cn(
                                    "block rounded-xl border p-4 text-sm font-medium no-underline hover:bg-muted",
                                  ),
                                )
                                .children(
                                  requests.length === 1
                                    ? "1 incoming request →"
                                    : requests.length + " incoming requests →",
                                ),
                            s.attempts.length || s.held
                              ? history
                              : h.section.class(panel).children(
                                  h.h2.class(label).children("Delivery route"),
                                  sending
                                    ? placeholder(
                                        "invoice.paid → Acme · Example subscriber",
                                      )
                                    : h.div
                                        .class(
                                          cn(
                                            "flex flex-wrap items-center gap-3 text-sm",
                                          ),
                                        )
                                        .children(
                                          BrandMark(h, {
                                            name: c.provider,
                                            title: titles[c.provider],
                                          }),
                                          c.event,
                                          Icons.ShortArrow(h),
                                          c.route === "both"
                                            ? "Analytics + Billing"
                                            : c.route === "billing"
                                              ? "Billing"
                                              : "Analytics",
                                        ),
                                  placeholder(
                                    "Use your own JSON or start with a sample. Delivery attempts will appear here.",
                                  ),
                                ),
                          ),
                        ),
            ),
          ),
      ),
    );
  },
});
