/** The workflow list and example share one grid. A radio change keeps
 * history and scroll position intact, including inside a linked example. */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import {
  tools,
  workflows,
  type FeatureBand,
  type WorkflowChoice,
} from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { Band, BandHeading, Lede } from "../../components/Layout.ts";
import { Preview, PreviewLine } from "../../components/Preview.ts";
import type { Links } from "../../Links.ts";
import { DeliveryDemo } from "./DeliveryDemo.ts";
import { LiveFeed } from "./LiveFeed.ts";
import { Providers } from "./Providers.ts";
import { Publishing } from "./Publishing.ts";
import { SignatureExample } from "./SignatureExample.ts";
import { Tools } from "./Tools.ts";

const Examples = <M>(h: Html.H<M>, band: FeatureBand) =>
  h.fieldset
    .attrs({ "aria-label": band.heading })
    .class(
      cn(
        "example-switch grid min-w-0 grid-cols-3 overflow-hidden rounded-xl border bg-background text-sm",
      ),
    )
    .children(
      band.tiles.map((tile, index) =>
        h.div
          .key(tile.title)
          .class(cn("contents"))
          .children(
            h.label
              .class(
                cn(
                  "flex cursor-pointer items-center justify-center gap-2 border-b bg-muted/40 py-3 font-medium text-muted-foreground hover:text-foreground max-sm:text-xs",
                ),
              )
              .children(
                h.input
                  .attrs({
                    type: "radio",
                    name: band.id,
                    value: tile.label,
                    checked: index === 0 ? "checked" : undefined,
                  })
                  .class(cn("sr-only")),
                Icon(h, tile.icon, 15),
                tile.label,
              ),
            h.div
              .attr("data-slot", "feature")
              .class(
                cn(
                  "col-span-full row-start-2 flex min-w-0 flex-col p-5 max-sm:p-3",
                ),
              )
              .children(
                h.h3
                  .class(cn("mb-1 text-base font-semibold"))
                  .children(tile.title),
                h.p
                  .class(cn("mb-4 text-sm text-muted-foreground"))
                  .children(tile.body),
                tile.preview._ === "live"
                  ? LiveFeed(h)
                  : Preview(h).children(
                      tile.preview.lines.map((line, i) =>
                        PreviewLine(h, line).key(String(i)),
                      ),
                    ),
              ),
          ),
      ),
    );

const Workflow = <M, C extends View.Input<M, unknown>>(
  h: Html.H<M>,
  id: string,
  choice: WorkflowChoice,
  preview: C,
) =>
  h.div
    .key(id)
    .class(cn("contents"))
    .children(
      h.label
        .class(
          cn(
            "relative flex cursor-pointer items-center gap-3 rounded-lg px-4 py-3 text-muted-foreground hover:bg-muted/50 hover:text-foreground max-md:justify-center max-md:gap-1.5 max-md:px-1 max-sm:flex-col max-sm:gap-1",
          ),
        )
        .children(
          h.input
            .attrs({
              type: "radio",
              name: "workflow",
              value: id,
              "aria-label": choice.label,
              "aria-controls": id,
            })
            .class(cn("absolute inset-0 size-full cursor-pointer opacity-0")),
          Icon(h, choice.icon, 18),
          h.span
            .class(cn("grid gap-0.5"))
            .children(
              h.span
                .class(cn("text-md font-medium tracking-tight max-md:hidden"))
                .children(choice.label),
              h.span
                .class(cn("text-sm font-medium md:hidden"))
                .children(choice.short),
              h.span
                .class(cn("text-sm text-muted-foreground max-md:hidden"))
                .children(choice.benefit),
            ),
        ),
      preview,
    );

export const Features = <M>(
  h: Html.H<M>,
  { links }: { readonly links: Links },
) =>
  h.div.class(cn("suite-width mx-auto px-7 max-sm:px-4")).children(
    h.div
      .attrs({
        id: "product",
        role: "group",
        "aria-label": "Webhook workflows",
      })
      .class(cn("workflows scroll-mt-13 border-t py-10 max-md:py-5"))
      .children(
        workflows.map((band) => {
          const heading = band.id + "-heading";
          return Workflow(
            h,
            band.id,
            band.choice,
            Band(h, {
              id: band.id,
              heading,
              class: cn("grid content-center gap-5 border-0 py-0 max-md:py-0"),
            }).children(
              h.div.children(
                BandHeading(h, { id: heading }).children(band.heading),
                Lede(h).children(band.lede),
              ),
              band.id === "receive" || band.id === "deliver"
                ? DeliveryDemo(h, band.id === "receive")
                : band.id === "send"
                  ? Publishing(h)
                  : Examples(h, band),
              h.div
                .class(
                  cn("flex flex-wrap items-center gap-x-5 gap-y-2 text-sm"),
                )
                .children(
                  h.a
                    .attr("href", links[band.action.link])
                    .class(cn("font-medium text-link hover:underline"))
                    .children(band.action.label, " →"),
                  band.id === "receive" ? Providers(h) : null,
                ),
            ),
          );
        }),
        Workflow(h, "local", tools.choice, Tools(h, { links })),
      ),
    Band(h, {
      heading: "signature-heading",
      class: cn("grid items-center gap-8 md:grid-cols-2 md:gap-14"),
    }).children(
      h.div.children(
        BandHeading(h, { id: "signature-heading" }).children(
          "Verify Stripe webhooks.",
        ),
        Lede(h).children(
          "Try an invalid signature to see what happens when the request body changes after Stripe signs it.",
        ),
        h.a
          .attr("href", links.verification)
          .class(
            cn(
              "mt-4 inline-block text-sm font-medium text-link hover:underline",
            ),
          )
          .children("Read the verification guide →"),
      ),
      SignatureExample(h),
    ),
  );
