/**
 * The picture in the "Inspect every request" tile: invented requests
 * arriving, one every beat, the newest on top.
 *
 * No script moves it. The requests are one long list, which the
 * stylesheet's `feed` animation slides down a row at a time behind the
 * tile's frame; the list ends with the rows it begins with, so when it
 * starts again nothing is seen to jump. How old a row is depends only on
 * where it sits, so the ages are written once, over the list, and stay
 * put. For a reader who asked for less motion the list rests where it is.
 *
 * The animation is written for the numbers below: a row of 34 pixels, as
 * many beats to a turn as there are requests in `feed`, each of
 * `beatSeconds`. Change one and change `feed` in `styles/main.css` too;
 * a test holds the two together.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Dot, DotRow } from "#ui/status";
import { feed, type FeedItem, initialAges } from "../../Content.ts";
import { Preview, PreviewRow } from "../../components/Preview.ts";

/** How old a row is, as the feed says it: "now", "2s". */
export const ago = (age: number): string =>
  age < 1 ? "now" : `${Math.round(age)}s`;

/**
 * The list from top to bottom: the newest arrival first. It is one turn
 * of the feed, backwards, and then the rows the tile opens on again.
 */
export const rows: ReadonlyArray<FeedItem> = Array.from(
  { length: feed.length + initialAges.length },
  (_, index) => {
    const arrival = feed.length + initialAges.length - 1 - index;
    return feed[arrival % feed.length] as FeedItem;
  },
);

export const LiveFeed = <M>(h: Html.H<M>) =>
  Preview(h, { class: cn("h-34") })
    .attrs({ role: "img", "aria-label": "Requests arriving" })
    .children(
      // The row a request has just arrived in, lit for a moment.
      h.div.class(
        cn(
          "absolute inset-x-0 top-0 h-8.5 animate-arrive motion-reduce:hidden",
        ),
      ),
      h.div
        .attr("data-slot", "feed")
        .class(cn("relative animate-feed"))
        .children(
          rows.map((item, index) =>
            PreviewRow(h, { class: cn("pr-11") })
              .key(String(index))
              .children(
                h.b.class(cn("font-medium")).children(item.source),
                h.span
                  .class(cn("truncate font-mono text-muted-foreground"))
                  .children(item.event),
                h.span.class(cn("flex-1")),
                DotRow(h, { class: cn("mr-0") }).children(
                  Array.from({ length: item.to }, (_, dot) =>
                    Dot(h, { tone: "success", size: "sm" }).key(String(dot)),
                  ),
                ),
              ),
          ),
        ),
      h.div
        .class(cn("absolute top-0 right-3 font-mono text-faint-foreground"))
        .children(
          initialAges.map((age) =>
            h.div
              .key(String(age))
              .class(cn("flex h-8.5 items-center justify-end"))
              .children(ago(age)),
          ),
        ),
    );
