/** The anonymous dashboard has capture authority only. Render private
 * history on the server without hydration, analytics or tenant queries. */
import {
  Inbox,
  maxRequests,
  requestCount,
  maxExamples,
} from "@durablehooks/api/GuestInbox";
import { Head } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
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
import { ActivityTabs } from "../components/ActivitySwitch.ts";
import { formattedBody } from "../../lib/FormattedBody.ts";

export const View = Schema.Literals([
  "activity",
  "deliveries",
  "overview",
  "receive",
  "destinations",
  "send",
  "agent",
]);
const names = {
  activity: "Activity",
  deliveries: "Activity",
  overview: "Overview",
  receive: "Incoming events",
  destinations: "Destinations",
  send: "Outgoing events",
  agent: "CLI & agents",
};
export const WorkspacePage = Html.component({
  name: "WorkspacePage",
  props: Schema.Struct({
    inbox: Inbox,
    view: View,
    problem: Schema.String,
    signUpOpen: Schema.Boolean,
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
      inbox: { requests, url, expires },
      view,
      problem,
      signUpOpen,
      now,
    } = h.props;
    const path = "/inbox/workspace";
    const link = (v: typeof View.Type) =>
      v === "activity" ? path : path + "?view=" + v;
    const nav = (
      v: typeof View.Type,
      icon: ReturnType<typeof Icons.Send<never>>,
    ) =>
      SidebarItem(h, {
        label: names[v],
        icon,
        href: link(v),
        current: v === view || (view === "deliveries" && v === "activity"),
        class: cn("shrink-0 text-sm"),
      });
    const muted = cn("text-sm text-muted-foreground");
    const label = cn("text-lg font-semibold tracking-tight");
    const center = cn("mx-auto mt-10 max-w-xl space-y-4 md:mt-20");
    const used = requestCount(requests);
    const full = used >= maxRequests;
    const examplesFull = requests.length - used >= maxExamples;
    const command =
      "curl -X POST " +
      url +
      ' -H \'Content-Type: application/json\' -d \'{"type":"order.created","id":"ord_301"}\'';
    const copy = (id: string, text: string) =>
      h.button
        .attrs({ "data-copy": id, hidden: "", type: "button" })
        .class(buttonVariants({ variant: "outline", size: "sm" }))
        .children(text);
    const capture = () =>
      h.div
        .class(
          cn(
            "flex min-w-0 items-center gap-2 rounded-lg border bg-muted/30 p-1.5 pl-3",
          ),
        )
        .children(
          h.code
            .attr("id", "capture")
            .class(
              cn(
                "min-w-0 flex-1 overflow-x-auto py-1 text-xs whitespace-nowrap select-all",
              ),
            )
            .children(url),
          copy("capture", "Copy URL"),
        );
    const example = (small = false) =>
      !examplesFull &&
      h.form.attrs({ action: path + "?example=1", method: "post" }).children(
        h.button
          .attr("type", "submit")
          .class(buttonVariants(small ? { size: "sm", variant: "ghost" } : {}))
          .children(
            Icons.Send(h, 15),
            small ? "Send example" : "Send example webhook",
          ),
      );
    const keep = () =>
      h.a
        .attr("data-keep", url)
        .attr("href", signUpOpen ? "/app/sign-up" : "/app")
        .class(buttonVariants({ size: "sm", variant: "outline" }))
        .children("Keep workspace");
    const incoming = view === "activity" || view === "receive";
    const terminal = () =>
      h.div
        .class(cn("space-y-3"))
        .children(
          h.div
            .class(cn("flex items-center justify-between"))
            .children(
              h.h2.class(cn("font-medium")).children("Send from your terminal"),
              copy("curl", "Copy cURL"),
            ),
          h.pre
            .attr("id", "curl")
            .class(
              cn(
                "rounded-lg border bg-muted p-4 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-all",
              ),
            )
            .children(command),
        );
    const history = () =>
      h.div.class(cn("space-y-4")).children(
        used === 0
          ? h.section
              .class(cn("space-y-3 rounded-xl border bg-muted/20 p-4"))
              .children(
                h.h2
                  .class(cn("font-medium"))
                  .children("Now try your own webhook"),
                h.p
                  .class(muted)
                  .children(
                    "Use this URL in your app or provider’s webhook settings. Examples don’t use your request allowance.",
                  ),
                capture(),
                h.pre.attrs({ id: "curl", hidden: "" }).children(command),
                h.p
                  .attrs({ id: "agent", hidden: "" })
                  .children(
                    "Send one synthetic order.created POST to this temporary test URL and report the HTTP status. Use no credentials or private data. Do not print the URL. " +
                      url,
                  ),
                h.div
                  .class(cn("flex flex-wrap gap-2"))
                  .children(
                    copy("curl", "Copy cURL"),
                    copy("agent", "Copy for agent"),
                  ),
              )
          : capture(),
        h.div
          .class(cn("flex items-center justify-between"))
          .children(h.h2.class(muted).children("Recent events"), example(true)),
        h.div.class(cn("divide-y rounded-lg border")).children(
          requests.map((row, index) => {
            const pretty = formattedBody(row.body);
            return h.details
              .key(String(index))
              .attr("open", index === 0 ? "" : undefined)
              .class(cn("group"))
              .children(
                h.summary
                  .class(
                    cn(
                      "cursor-pointer px-4 py-3 text-sm group-open:bg-muted/60",
                    ),
                  )
                  .children(
                    h.span
                      .class(
                        cn(
                          "inline-flex max-w-full flex-wrap items-center gap-2 align-middle",
                        ),
                      )
                      .children(
                        h.span
                          .class(
                            cn(
                              "rounded bg-success/10 px-1.5 py-0.5 text-xs text-success",
                            ),
                          )
                          .children("Received"),
                        h.span
                          .class(cn("font-medium break-all"))
                          .children(row.example ?? "POST"),
                        row.example &&
                          h.span
                            .class(
                              cn(
                                "rounded bg-primary/5 px-1.5 text-xs text-muted-foreground",
                              ),
                            )
                            .children("Example"),
                        h.time
                          .class(cn("text-xs text-muted-foreground"))
                          .children(
                            new Date(row.at).toISOString().slice(11, 19) +
                              " UTC",
                          ),
                      ),
                  ),
                h.div.class(cn("space-y-3 p-4")).children(
                  h.div
                    .class(cn("flex flex-wrap items-center gap-2 text-xs"))
                    .children(
                      h.code
                        .class(cn("break-all"))
                        .children(
                          "POST · " + (row.contentType || "No content type"),
                        ),
                      ShellBarSpacer(h),
                      copy("raw-" + index, "Copy body"),
                    ),
                  h.pre
                    .attrs({
                      id: "raw-" + index,
                      hidden: pretty === undefined ? undefined : "",
                      "data-original": encodeURIComponent(row.body),
                    })
                    .class(
                      cn(
                        "max-h-96 overflow-auto rounded-md bg-muted p-4 text-xs whitespace-pre-wrap break-all",
                      ),
                    )
                    .children(row.body),
                  pretty !== undefined &&
                    h.pre
                      .class(
                        cn(
                          "max-h-96 overflow-auto rounded-md bg-muted p-4 text-xs leading-relaxed whitespace-pre-wrap break-all",
                        ),
                      )
                      .children(pretty),
                  h.p
                    .class(cn("text-xs text-muted-foreground"))
                    .children(
                      "Captured only. No signature check or forwarding.",
                    ),
                ),
              );
          }),
        ),
      );
    const agent = () =>
      h.section.class(center).children(
        h.h2.class(label).children("Use your terminal or coding agent"),
        terminal(),
        h.h2
          .class(cn("border-t pt-5 font-medium"))
          .children("Already ran dh init receive?"),
        h.p
          .class(muted)
          .children(
            "Run dh inbox --pair in your own terminal. Enter the single-use code within five minutes to replace this browser’s temporary workspace with the CLI inbox, including its private requests.",
          ),
        h.form
          .attrs({ method: "post", action: "/inbox/pair" })
          .class(cn("flex flex-wrap gap-2"))
          .children(
            h.input
              .attrs({
                name: "code",
                type: "password",
                "aria-label": "Pairing code",
                placeholder: "Pairing code",
                autocomplete: "off",
                required: "",
              })
              .class(inputVariants({ class: cn("min-w-36 flex-1") })),
            h.button
              .attr("type", "submit")
              .class(buttonVariants())
              .children("Open CLI workspace"),
          ),
      );
    const content = () => {
      if (view === "agent") return agent();
      if (view === "overview")
        return h.section
          .class(center)
          .children(
            h.h2
              .class(label)
              .children(used + " of " + maxRequests + " requests received"),
            capture(),
            h.p
              .class(muted)
              .children(
                "Test requests expire at " +
                  new Date(expires).toISOString().slice(11, 16) +
                  " UTC. Sign in and confirm where to keep this URL for future requests.",
              ),
            h.a
              .attr("href", path)
              .class(buttonVariants())
              .children("View Activity"),
          );
      if (!incoming)
        return h.section
          .class(center)
          .children(
            h.h2
              .class(label)
              .children(
                view === "send"
                  ? "Send events to subscribers"
                  : view === "deliveries"
                    ? "No deliveries yet"
                    : "Forward requests to your app",
              ),
            h.p
              .class(muted)
              .children(
                view === "send"
                  ? "Sign in to add a subscriber and publish events to its endpoint."
                  : "This temporary workspace only captures requests. Sign in to keep the URL, connect a destination and track delivery attempts.",
              ),
            keep(),
          );
      if (requests.length) return history();
      return h.section
        .class(center)
        .children(
          h.div
            .class(
              cn(
                "flex size-10 items-center justify-center rounded-xl bg-muted text-link",
              ),
            )
            .children(Icons.Inbox(h, 22)),
          h.div
            .class(cn("space-y-1.5"))
            .children(
              h.h2.class(label).children("Receive your first webhook"),
              h.p
                .class(muted)
                .children(
                  "Send a POST to this URL or try an example. The request body and content type will appear here.",
                ),
            ),
          h.div
            .class(cn("space-y-2"))
            .children(
              capture(),
              h.p
                .class(cn("text-xs text-muted-foreground"))
                .children(
                  "Use test data only. Anyone with this URL can send requests.",
                ),
            ),
          view === "receive" && terminal(),
          example(),
        );
    };
    return Shell(h).children(
      h.a
        .attr("href", "#main")
        .class(cn("sr-only focus:not-sr-only"))
        .children("Skip to content"),
      ShellBar(h).children(
        h.a.attr("href", "/").children(Orbit(h, 24, true)),
        ShellBarSlash(h),
        h.span.class(cn("text-sm font-medium")).children("My workspace"),
        ShellBarSlash(h),
        h.span.class(muted).children("Test"),
        ShellBarSpacer(h),
        incoming &&
          !full &&
          h.span
            .attrs({ id: "waiting", "data-count": String(requests.length) })
            .class(cn("text-xs text-muted-foreground"))
            .children("Listening"),
      ),
      ShellBody(h).children(
        Sidebar(h).children(
          h.nav
            .attr("aria-label", "Workspace")
            .class(cn("flex gap-1 overflow-x-auto p-3 md:flex-col md:pt-5"))
            .children(
              nav("overview", Icons.LayoutDashboard(h)),
              nav("activity", Icons.History(h)),
              nav("receive", Icons.Inbox(h)),
              nav("destinations", Icons.Split(h)),
              nav("send", Icons.Send(h)),
              nav("agent", Icons.Terminal(h)),
            ),
        ),
        ShellMain(h)
          .attr("id", "main")
          .children(
            h.div
              .class(
                cn(
                  "flex flex-wrap items-center gap-2 border-b bg-inbound/5 px-4 py-2 text-xs md:px-8",
                ),
              )
              .children(
                h.span.class(cn("font-medium")).children("Temporary workspace"),
                h.span
                  .attrs({
                    id: "expiry",
                    "data-expires": String(expires - now),
                  })
                  .children(Math.ceil((expires - now) / 60000) + " min left"),
                h.span
                  .class(cn("max-sm:order-last max-sm:basis-full"))
                  .children("· " + used + " of " + maxRequests + " requests"),
                ShellBarSpacer(h),
                keep(),
              ),
            Page(h, { width: "full" }).children(
              PageHeader(h, {
                title: names[view],
                beside:
                  view === "activity" || view === "deliveries"
                    ? ActivityTabs(
                        h,
                        view === "deliveries",
                        path,
                        link("deliveries"),
                      )
                    : null,
              }),
              problem &&
                h.p
                  .attr("role", "alert")
                  .class(cn("mb-4 text-sm text-destructive"))
                  .children(problem),
              examplesFull &&
                !full &&
                h.p
                  .class(cn("mb-4 text-sm"))
                  .children(
                    "Example limit reached. You can still send requests to your URL.",
                  ),
              full &&
                h.p
                  .class(cn("mb-4 text-sm font-medium"))
                  .children(
                    "Request limit reached. Keep this URL to receive more webhooks after signing in.",
                  ),
              content(),
            ),
          ),
      ),
    );
  },
});
