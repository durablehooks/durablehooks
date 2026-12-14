/** The homepage opens the same setup choices as /start. Only submitting
 * Receive allocates an inbox, so looking around has no side effects. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Copy, Cross, ShortArrow } from "#ui/icons";
import { gettingStarted } from "../Content.ts";
import type { Links } from "../Links.ts";
import { Icon } from "./Icon.ts";
import { Lede, PageHead, PageTitle } from "./Layout.ts";

export const quickstartTrigger = {
  type: "button",
  popovertarget: "quickstart",
} as const;

export const Quickstart = <M>(h: Html.H<M>, links: Links, compact = false) => [
  compact
    ? h.h2
        .attr("id", "quickstart-title")
        .class(
          cn("mb-4 pr-9 text-2xl max-sm:text-xl font-semibold tracking-tight"),
        )
        .children(gettingStarted.title)
    : PageHead(h).children(
        PageTitle(h).children(gettingStarted.title),
        Lede(h).children(gettingStarted.description),
      ),
  !compact &&
    h.form
      .attrs({ action: "/inbox/workspace", method: "post" })
      .class(
        cn(
          "mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 p-4",
        ),
      )
      .children(
        h.div
          .class(cn("min-w-0 flex-1 basis-56"))
          .children(
            h.p
              .class(cn("font-medium"))
              .children("Try Durablehooks without an account"),
            h.p
              .class(cn("text-sm text-muted-foreground"))
              .children(
                "Get a working webhook URL and inspect your first request in Activity.",
              ),
          ),
        h.button
          .attr("type", "submit")
          .class(buttonVariants())
          .children("Try Durablehooks", ShortArrow(h)),
      ),
  h.div.class(cn("grid gap-4 max-sm:gap-3 sm:grid-cols-2")).children(
    gettingStarted.paths.map((path) => {
      const receive = path.primary.link === "inbox";
      const title = compact ? h.h3 : h.h2;
      const direction = receive ? "receive" : "send";
      return h.div
        .key(path.title)
        .class(cn("flex min-w-0 flex-col rounded-xl border bg-background"))
        .children(
          h.div
            .class(cn("flex flex-1 flex-col items-start p-6 max-sm:p-4"))
            .children(
              title
                .attr("id", "start-" + direction)
                .class(
                  cn(
                    "flex items-center gap-2 text-lg font-semibold tracking-tight",
                  ),
                )
                .children(
                  h.span
                    .class(cn(receive ? "text-inbound" : "text-outbound"))
                    .children(Icon(h, path.icon, 19)),
                  path.title,
                ),
              h.p
                .class(cn("mt-1.5 mb-3 flex-1 text-sm text-muted-foreground"))
                .children(path.body),
              receive
                ? h.form
                    .attrs({ action: links.inbox, method: "post" })
                    .children(
                      h.button
                        .attr("type", "submit")
                        .class(buttonVariants())
                        .children(path.primary.label, ShortArrow(h)),
                    )
                : h.a
                    .attr("href", links[path.primary.link])
                    .class(buttonVariants())
                    .children(path.primary.label, ShortArrow(h)),
            ),
          h.div.class(cn("grid border-t px-5 py-0.5 max-sm:px-4")).children(
            !compact &&
              path.links.map((link) =>
                h.a
                  .key(link.link)
                  .attr("href", links[link.link])
                  .class(
                    cn(
                      "flex items-center gap-2 py-2.5 text-sm font-medium hover:text-link",
                    ),
                  )
                  .children(Icon(h, link.icon, 15), link.label),
              ),
            h.div.class(cn("min-w-0")).children(
              h.a
                .attr("href", links[path.agent])
                .class(
                  cn(
                    "flex items-center gap-2 py-2.5 text-sm font-medium hover:text-link",
                  ),
                )
                .children(Icon(h, "Braces", 15), gettingStarted.fallback),
              h.button
                .attrs({
                  type: "button",
                  hidden: "",
                  "data-prompt": direction,
                  "aria-describedby": "start-" + direction,
                })
                .class(
                  cn(
                    "flex w-full cursor-pointer items-center gap-2 py-2.5 text-sm font-medium hover:text-link",
                  ),
                )
                .children(
                  Copy(h, 15),
                  h.span
                    .attr("aria-live", "polite")
                    .children(gettingStarted.prompt),
                ),
              h.textarea
                .attrs({
                  hidden: "",
                  readonly: "",
                  "aria-label": path.title + " prompt",
                  rows: "5",
                })
                .class(
                  cn(
                    "mb-3 w-full rounded-md border bg-muted/30 p-2 font-mono text-xs select-all",
                  ),
                ),
            ),
          ),
        );
    }),
  ),
  h.div
    .class(
      cn(
        "mt-4 flex flex-wrap items-center justify-between gap-3 max-sm:gap-2 text-sm",
      ),
    )
    .children(
      h.span
        .class(cn("flex items-center gap-2 text-muted-foreground"))
        .children(
          Icon(h, "Terminal", 16),
          h.code
            .class(cn("select-all font-mono text-foreground"))
            .children("npx durablehooks init"),
        ),
      compact &&
        h.a
          .attr("href", links.start)
          .class(cn("font-medium text-link hover:underline"))
          .children("All setup options →"),
    ),
];

export const QuickstartPopover = <M>(h: Html.H<M>, links: Links) =>
  h.div
    .attrs({
      id: quickstartTrigger.popovertarget,
      popover: "auto",
      role: "dialog",
      "aria-labelledby": "quickstart-title",
    })
    .class(
      cn(
        "quickstart m-auto max-h-11/12 w-11/12 max-w-3xl overflow-y-auto overscroll-contain rounded-2xl border bg-popover p-6 text-foreground shadow-xl backdrop:backdrop-blur-xs max-sm:p-4",
      ),
    )
    .children(
      h.button
        .attrs({
          ...quickstartTrigger,
          popovertargetaction: "hide",
          "aria-label": "Close quickstart",
          autofocus: "",
        })
        .class(
          cn(
            "absolute top-5 right-5 cursor-pointer rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground max-sm:top-4 max-sm:right-3",
          ),
        )
        .children(Cross(h, 17)),
      ...Quickstart(h, links, true),
    );
