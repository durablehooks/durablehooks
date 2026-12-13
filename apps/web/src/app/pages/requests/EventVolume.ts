/** A histogram of the visible results only. Filters and pagination must never
 * present a partial page as the entire environment's traffic. */
import type { Html } from "@effect/ui/html";
import { DateTime } from "effect";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { ChartBar, ChartBars, ChartSegment, chartShare } from "#ui/chart";

export const EventVolume = <M>(
  h: Html.H<M>,
  items: ReadonlyArray<{ readonly receivedAt: DateTime.Utc }>,
) => {
  if (items.length < 2) return null;
  const times = items.map((item) => DateTime.toEpochMillis(item.receivedAt));
  const earliest = Math.min(...times);
  const end = Math.max(...times);
  const width = Math.max(1000, Math.ceil((end - earliest + 1) / 32));
  const start = end + 1 - width * 32;
  const buckets = Array.from({ length: 32 }, (_, index) => {
    const from = start + index * width;
    return {
      from,
      count: times.filter((time) => time >= from && time < from + width).length,
    };
  });
  const peak = Math.max(...buckets.map((bucket) => bucket.count));
  return h.div.class(cn("mb-4 rounded-lg border p-4 max-md:hidden")).children(
    h.div
      .class(
        cn(
          "mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground",
        ),
      )
      .children(
        h.span
          .class(cn("font-medium text-foreground"))
          .children("Events on this page · ", String(items.length)),
        Format.moment(DateTime.makeUnsafe(start)) +
          " – " +
          Format.moment(DateTime.makeUnsafe(end)),
      ),
    ChartBars(h, {
      label: "Events on this page by time received",
      class: cn("h-20"),
    }).children(
      buckets.map(({ from, count }) =>
        ChartBar(h, {
          label:
            Format.moment(DateTime.makeUnsafe(from)) +
            " · " +
            count +
            " events",
        })
          .key(String(from))
          .children(
            count > 0 &&
              ChartSegment(h, {
                tone: "default",
                class: cn("bg-link"),
                share: chartShare(count, peak),
              }),
          ),
      ),
    ),
  );
};
