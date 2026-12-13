/** Each workflow is a shareable fragment. CSS selects the matching section
 * so browser history works without hydrating the public site. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { hero, workflows, type FeatureBand } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { Band, BandHeading, Lede } from "../../components/Layout.ts";
import { Preview, PreviewLine } from "../../components/Preview.ts";
import type { Links } from "../../Links.ts";
import { DeliveryDemo } from "./DeliveryDemo.ts";
import { LiveFeed } from "./LiveFeed.ts";
import { Providers } from "./Providers.ts";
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

export const Features = <M>(
  h: Html.H<M>,
  { links }: { readonly links: Links },
) =>
  h.div.class(cn("suite-width workflows mx-auto px-7 max-sm:px-4")).children(
    h.nav
      .attr("aria-label", "Webhook workflows")
      .class(
        cn(
          "flex items-center justify-between gap-3 border-y text-muted-foreground",
        ),
      )
      .children(
        hero.shortcuts.map((item) =>
          h.a
            .key(item.link)
            .attr("href", links[item.link])
            .class(
              cn(
                "flex items-center gap-2 px-1 py-5 font-medium hover:text-foreground max-md:flex-col max-md:px-0 max-md:py-3 max-md:text-xs",
              ),
            )
            .children(Icon(h, item.icon, 17), item.label),
        ),
      ),
    workflows.map((band) => {
      const heading = band.id + "-heading";
      return Band(h, {
        id: band.id,
        heading,
        class: cn("grid items-center gap-8 border-0 md:grid-cols-2"),
      })
        .key(band.id)
        .children(
          h.div.children(
            BandHeading(h, { id: heading, class: cn("text-4xl") }).children(
              band.heading,
            ),
            Lede(h, { class: cn("mb-5 max-w-md") }).children(band.lede),
            h.a
              .attr("href", links[band.action.link])
              .class(cn("font-medium hover:underline"))
              .children(band.action.label, " →"),
            band.id === "receive" ? Providers(h) : null,
          ),
          band.id === "receive" || band.id === "deliver"
            ? DeliveryDemo(h, band.id === "receive")
            : Examples(h, band),
        );
    }),
    Tools(h, { links }),
  );
