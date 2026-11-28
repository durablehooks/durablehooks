/**
 * What follows the sending features: the list of places a sent webhook
 * can be delivered to, and the portal a product embeds for its customers,
 * with a picture of it.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Dot } from "#ui/status";
import { destinations, destinationsHeading, portal } from "../../Content.ts";
import { Emblem, emblemLabel } from "../../components/Emblem.ts";
import { Icon } from "../../components/Icon.ts";
import { IconBox } from "../../components/IconBox.ts";
import { PictureButton, PreviewRow } from "../../components/Preview.ts";
import { Ticks } from "../../components/Ticks.ts";

/** "Deliver to", and each place by its mark and name. */
export const Channels = <M>(h: Html.H<M>) =>
  h.div
    .class(
      cn(
        "mt-4 flex flex-wrap items-center gap-x-3.5 gap-y-2.5 rounded-lg border px-4 py-3.5",
      ),
    )
    .children(
      h.b
        .class(cn("mr-1 font-semibold whitespace-nowrap"))
        .children(destinationsHeading),
      h.ul.class(cn("contents")).children(
        destinations.map((mark) =>
          h.li
            .key(emblemLabel(mark))
            .class(
              cn(
                "inline-flex h-7.5 items-center gap-2 rounded-full border bg-background pr-3 pl-2 font-medium whitespace-nowrap",
              ),
            )
            .children(Emblem(h, mark, { size: 15 }), emblemLabel(mark)),
        ),
      ),
    );

const mono = "truncate font-mono text-muted-foreground";
const spacer = <M>(h: Html.H<M>) => h.span.class(cn("flex-1"));

/** The portal, said in a few lines beside a picture of one in someone's app. */
export const Portal = <M>(h: Html.H<M>) => {
  const { picture } = portal;
  const { crumbs, endpoints, deliveries } = picture;
  const tone = (ok: boolean) => (ok ? "success" : "destructive");
  return h.div
    .class(cn("mt-4 grid grid-cols-12 overflow-hidden rounded-lg border"))
    .children(
      h.div
        .class(cn("col-span-5 self-center p-6 max-md:col-span-12"))
        .children(
          IconBox(h, { tone: "out" }).children(Icon(h, "AppWindow", 17)),
          h.h3
            .class(cn("mb-1 text-xl font-semibold tracking-tight"))
            .children(portal.title),
          h.p
            .class(cn("mb-4 text-base leading-normal text-muted-foreground"))
            .children(portal.body),
          Ticks(h, { items: portal.ticks }),
        ),
      h.div
        .attrs({ role: "img", "aria-label": picture.label })
        .class(
          cn(
            "col-span-7 min-w-0 border-l bg-muted px-6 pt-6 max-md:col-span-12 max-md:border-t max-md:border-l-0",
          ),
        )
        .children(
          h.div
            .class(
              cn(
                "overflow-hidden rounded-t-lg border border-b-0 bg-background text-xs shadow-float",
              ),
            )
            .children(
              h.div
                .class(
                  cn(
                    "flex h-8.5 items-center gap-1.5 border-b bg-muted px-3 whitespace-nowrap text-faint-foreground",
                  ),
                )
                .children(
                  crumbs.host,
                  h.span.children("/"),
                  crumbs.section,
                  h.span.children("/"),
                  h.b
                    .class(cn("font-medium text-foreground"))
                    .children(crumbs.page),
                ),
              h.div
                .class(cn("flex items-center gap-2 border-b px-3 pt-2.5 pb-2"))
                .children(
                  h.b.class(cn("font-semibold")).children(endpoints.heading),
                  spacer(h),
                  PictureButton(h, { primary: true }).children(endpoints.add),
                ),
              endpoints.rows.map((row) =>
                PreviewRow(h).children(
                  Dot(h, { tone: tone(row.ok) }),
                  h.span.class(cn(mono)).children(row.url),
                  spacer(h),
                  Badge(h, { class: cn(row.mono && "font-mono") }).children(
                    row.events,
                  ),
                ),
              ),
              h.div
                .class(cn("flex items-center gap-2 border-b px-3 pt-2.5 pb-2"))
                .children(
                  h.b.class(cn("font-semibold")).children(deliveries.heading),
                ),
              deliveries.rows.map((row, index) =>
                PreviewRow(h, {
                  class: cn(
                    index === deliveries.rows.length - 1 && "border-b-0",
                  ),
                }).children(
                  Dot(h, { tone: tone(row.ok) }),
                  h.span.class(cn(mono)).children(row.event),
                  spacer(h),
                  h.span
                    .class(cn("font-mono text-faint-foreground"))
                    .children(row.result),
                  "replay" in row && PictureButton(h).children(row.replay),
                ),
              ),
            ),
        ),
    );
};
