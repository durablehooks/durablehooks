/**
 * A band of features: a small label in the band's colour, a heading, a
 * line, and a grid of tiles. Each tile is an icon, a title, one sentence
 * and a small picture of that part of the product. The home page has
 * two of these, laid out from `Content.ts`.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import type { FeatureBand, Tile } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { IconBox } from "../../components/IconBox.ts";
import {
  Band,
  BandHeading,
  Kicker,
  Lede,
  Wrap,
} from "../../components/Layout.ts";
import { Preview, PreviewLine } from "../../components/Preview.ts";
import type { Links } from "../../Links.ts";
import { DeliveryDemo } from "./DeliveryDemo.ts";
import { LiveFeed } from "./LiveFeed.ts";

const FeatureTile = <M>(
  h: Html.H<M>,
  tile: Tile,
  direction: FeatureBand["direction"],
) =>
  h.div
    .key(tile.title)
    .attr("data-slot", "feature")
    .class(cn("flex min-w-0 flex-col bg-background px-5 pt-5"))
    .children(
      IconBox(h, { tone: direction }).children(Icon(h, tile.icon, 17)),
      h.h3
        .class(cn("mb-1 text-md font-semibold tracking-tight"))
        .children(tile.title),
      h.p
        .class(cn("mb-4.5 text-base leading-normal text-muted-foreground"))
        .children(tile.body),
      tile.preview._ === "live"
        ? LiveFeed(h)
        : Preview(h).children(
            tile.preview.lines.map((line, index) =>
              PreviewLine(h, line).key(String(index)),
            ),
          ),
    );

/** A band's heading and its grid of tiles. */
export const Features = <M>(
  h: Html.H<M>,
  options: { readonly band: FeatureBand; readonly links: Links },
) => {
  const { band } = options;
  const heading = `${band.id}-heading`;
  return Band(h, { id: band.id, heading }).children(
    Wrap(h).children(
      h.div.class(cn("mb-10 grid items-center gap-10 md:grid-cols-2")).children(
        h.div.children(
          Kicker(h, { tone: band.direction }).children(
            Icon(h, band.kicker.icon, 13),
            band.kicker.text,
          ),
          BandHeading(h, { id: heading }).children(band.heading),
          Lede(h, { class: cn("mb-4") }).children(band.lede),
          h.a
            .attr(
              "href",
              band.direction === "in"
                ? options.links.verification
                : options.links.replay,
            )
            .class(cn("font-medium hover:underline"))
            .children(
              band.direction === "in"
                ? "Explore signature checks →"
                : "Learn about replay →",
            ),
        ),
        DeliveryDemo(h, band.direction === "in"),
      ),
      h.div
        .class(
          cn(
            "grid grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border max-md:grid-cols-2 max-sm:grid-cols-1",
          ),
        )
        .children(
          band.tiles.map((tile) => FeatureTile(h, tile, band.direction)),
        ),
    ),
  );
};
