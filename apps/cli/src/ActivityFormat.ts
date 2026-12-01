/**
 * How an environment's activity is shown in a terminal.
 *
 * Held webhooks (failed verification, given no delivery) are a part of
 * those received, and are shown beside them only when there were some:
 * an environment whose sources do not verify reads as it always did.
 */
import type { Activity } from "@durablehooks/delivery/application/Activity";
import { DateTime } from "effect";

const windows = {
  "1h": "hour",
  "24h": "24 hours",
  "7d": "7 days",
} as const;

const count = (value: number): string => value.toLocaleString("en-US");

/** Columns padded to the widest cell in each, two spaces apart. */
const table = (rows: ReadonlyArray<ReadonlyArray<string>>): Array<string> => {
  const widths: Array<number> = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows.map((row) =>
    `  ${row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ")}`.trimEnd(),
  );
};

/**
 * The counts of a window, then its sources and destinations. Retried
 * attempts are counted beside failures: a destination that is down shows
 * there long before its deliveries run out of retries and fail.
 */
export const summary = (activity: Activity): string => {
  const span = windows[activity.window];
  const lines = [
    `The last ${span}, to ${DateTime.formatIso(activity.until)}`,
    "",
    ...table([
      [
        "received",
        count(activity.received),
        `(${count(activity.receivedBefore)} in the ${span} before)`,
      ],
      ...(activity.held > 0
        ? [
            [
              "held",
              count(activity.held),
              "(of those received: failed verification, not delivered)",
            ],
          ]
        : []),
      ["delivered", count(activity.delivered)],
      ["failed", count(activity.failed)],
      [
        "retried",
        count(activity.retried),
        "(attempts that failed, to be tried again)",
      ],
      ["pending", count(activity.pending), "(now)"],
    ]),
    // Outside the table: its one long cell would push the notes beside the
    // counts far to the right.
    `  response   ${
      activity.responseMillis === null
        ? "-"
        : `${count(activity.responseMillis.median)} ms median, ${count(activity.responseMillis.p95)} ms p95`
    }`,
  ];
  if (activity.sources.length > 0) {
    const anyHeld = activity.sources.some((source) => source.held > 0);
    lines.push(
      "",
      "Sources",
      ...table(
        activity.sources.map((source) => [
          source.source ?? "(none)",
          `${count(source.received)} received`,
          ...(anyHeld ? [`${count(source.held)} held`] : []),
          `${count(source.delivered)} delivered`,
          `${count(source.failed)} failed`,
          `${count(source.retried)} retried`,
        ]),
      ),
    );
  }
  if (activity.destinations.length > 0) {
    lines.push(
      "",
      "Destinations",
      ...table(
        activity.destinations.map((destination) => [
          destination.destination,
          `${count(destination.delivered)} delivered`,
          `${count(destination.failed)} failed`,
          `${count(destination.retried)} retried`,
        ]),
      ),
    );
  }
  return lines.join("\n");
};
