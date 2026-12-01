/**
 * Adds to an environment's counts. The repositories that store requests and
 * attempts call these inside the transaction that stores the change, so a
 * count and the thing it counts are written together or not at all.
 *
 * A request's verdict is counted with it: a held request is received, as
 * every stored request is, and also failed and held, so "received" keeps
 * its meaning and held is a part of it, as failed is of deliveries.
 *
 * Each is one statement: insert the slot's row, or add to it if it is there.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import * as Stats from "@durablehooks/delivery/domain/Stats";
import { sql } from "drizzle-orm";
import type { DateTime } from "effect";
import { deliveryStats, requestStats } from "./schema.ts";

/** The duration bucket columns, in the order of `Stats.durationEdges`. */
export const durationColumns = [
  "d00",
  "d01",
  "d02",
  "d03",
  "d04",
  "d05",
  "d06",
  "d07",
  "d08",
  "d09",
  "d10",
  "d11",
  "d12",
  "d13",
  "d14",
  "d15",
] as const satisfies ReadonlyArray<keyof typeof deliveryStats.$inferSelect>;

/**
 * One request received, counted in the slot it was received in, with its
 * verdict: verified, or failed and whether held. One not checked adds to
 * `received` alone.
 */
export const requestReceived = (request: ReceivedRequest) => {
  const verification = request.verification;
  const verdict =
    verification === null
      ? {}
      : verification.status === "verified"
        ? { verified: 1 }
        : { failed: 1, ...(verification.held ? { held: 1 } : {}) };
  const set: Record<string, unknown> = {
    received: sql`${requestStats.received} + 1`,
  };
  for (const column of Object.keys(verdict) as Array<
    "verified" | "failed" | "held"
  >) {
    set[column] = sql`${requestStats[column]} + 1`;
  }
  return {
    values: {
      slot: Stats.slotOf(request.receivedAt),
      source: request.source ?? "",
      received: 1,
      ...verdict,
    },
    onConflict: {
      target: [requestStats.slot, requestStats.source],
      set,
    },
  };
};

/**
 * One attempt recorded, counted in the slot it was recorded in: its
 * duration always, and what it left the delivery as. Delivered or failed if
 * it settled the delivery, retried if it left it pending for another.
 */
export const attemptRecorded = (
  delivery: Delivery,
  durationMillis: number,
  at: DateTime.Utc,
) => {
  const outcome =
    delivery.status === "delivered"
      ? "delivered"
      : delivery.status === "failed"
        ? "failed"
        : "retried";
  const duration =
    durationColumns[Stats.durationBucket(durationMillis)] ?? "d15";
  return {
    values: {
      slot: Stats.slotOf(at),
      source: delivery.source ?? "",
      destination: delivery.destination,
      [outcome]: 1,
      [duration]: 1,
    },
    onConflict: {
      target: [
        deliveryStats.slot,
        deliveryStats.source,
        deliveryStats.destination,
      ],
      set: {
        [outcome]: sql`${deliveryStats[outcome]} + 1`,
        [duration]: sql`${deliveryStats[duration]} + 1`,
      },
    },
  };
};
