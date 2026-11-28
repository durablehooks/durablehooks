/**
 * What follows the sending features: the list of places a sent webhook
 * can be delivered to, and the portal a product embeds for its customers,
 * with a picture of it.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Dot } from "#ui/status";
import { destinations } from "../../Content.ts";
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
        .children("Deliver to"),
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
export const Portal = <M>(h: Html.H<M>) =>
  h.div
    .class(cn("mt-4 grid grid-cols-12 overflow-hidden rounded-lg border"))
    .children(
      h.div.class(cn("col-span-5 self-center p-6 max-md:col-span-12")).children(
        IconBox(h, { tone: "out" }).children(Icon(h, "AppWindow", 17)),
        h.h3
          .class(cn("mb-1 text-xl font-semibold tracking-tight"))
          .children("A portal for your customers"),
        h.p
          .class(cn("mb-4 text-base leading-normal text-muted-foreground"))
          .children(
            "Embed it in your app. Customers add endpoints, choose events, read logs and replay failures themselves.",
          ),
        Ticks(h, {
          items: [
            "Embed it, or send a link",
            "Your logo, colours and domain",
            "Fewer tickets about missing webhooks",
          ],
        }),
      ),
      h.div
        .attrs({
          role: "img",
          "aria-label":
            "A customer's webhook settings in your app: their endpoints and recent deliveries, with a failed one to replay",
        })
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
                  "yourapp.com",
                  h.span.children("/"),
                  "Settings",
                  h.span.children("/"),
                  h.b
                    .class(cn("font-medium text-foreground"))
                    .children("Webhooks"),
                ),
              h.div
                .class(cn("flex items-center gap-2 border-b px-3 pt-2.5 pb-2"))
                .children(
                  h.b.class(cn("font-semibold")).children("Endpoints"),
                  spacer(h),
                  PictureButton(h, { primary: true }).children("Add endpoint"),
                ),
              PreviewRow(h).children(
                Dot(h, { tone: "success" }),
                h.span
                  .class(cn(mono))
                  .children("https://hooks.globex.com/yourapp"),
                spacer(h),
                Badge(h, { class: "font-mono" }).children("invoice.*"),
              ),
              PreviewRow(h).children(
                Dot(h, { tone: "destructive" }),
                h.span
                  .class(cn(mono))
                  .children("https://ops.globex.com/events"),
                spacer(h),
                Badge(h).children("all events"),
              ),
              h.div
                .class(cn("flex items-center gap-2 border-b px-3 pt-2.5 pb-2"))
                .children(
                  h.b.class(cn("font-semibold")).children("Recent deliveries"),
                ),
              PreviewRow(h).children(
                Dot(h, { tone: "success" }),
                h.span.class(cn(mono)).children("invoice.paid"),
                spacer(h),
                h.span
                  .class(cn("font-mono text-faint-foreground"))
                  .children("200 · 2s ago"),
              ),
              PreviewRow(h, { class: "border-b-0" }).children(
                Dot(h, { tone: "destructive" }),
                h.span.class(cn(mono)).children("user.created"),
                spacer(h),
                h.span
                  .class(cn("font-mono text-faint-foreground"))
                  .children("503"),
                PictureButton(h).children("Replay"),
              ),
            ),
        ),
    );
