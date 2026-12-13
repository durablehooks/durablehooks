/**
 * A meter is one thing an environment counts, by name, and what it counts
 * is a whole number that only goes up within an hour.
 *
 * The names are the ones an environment's object counts today. They are
 * listed here so the object's columns and its tests agree on them, and on
 * nothing else: a report and the ledger carry a meter as a plain name with a
 * total (`MeterTotals`), so a meter added later reaches them with no change
 * to either. Which meters are billed, and at what price, is not here.
 */
import { Schema } from "effect";

/** Omission means unsupported for these counters. A producer that
 * measures them always includes them, even when the count is zero. */
export const verifiedMeters = [
  "verified_receipts",
  "verified_dispatches",
  "verified_recoveries",
] as const;

/** Every meter an environment's object counts today, in the order of docs/usage.md. */
export const meters = [
  /** Webhooks accepted and stored. */
  "requests",
  /** The bodies of those, in bytes. */
  "request_bytes",
  /**
   * Deliveries created for a request that is not a test event: when it is
   * received, when a check again releases it, and when a replay of it
   * gives it one to a destination routing has connected since. A replay
   * that reopens a delivery, and a retry, create none.
   */
  "deliveries",
  /**
   * Billable deliveries (docs/billing.md, "The unit"): a webhook received
   * or released counts its deliveries, or one if it has none, times its
   * body's 64 KiB chunks (`Billable.ts`); a delivery a replay creates
   * counts its webhook's chunks. Held webhooks, test events, retries and a
   * replay that reopens count nothing.
   */
  "billable",
  /** Attempts the dispatcher made, a retry included. */
  "attempts",
  /** Attempts a machine running `dh listen` made. */
  "relay_attempts",
  /** Deliveries settled as delivered. */
  "delivered",
  /** Deliveries settled as failed, the sweep's giving up included. */
  "failed",
  /**
   * Webhooks stored and held by verification (docs/signatures.md): not
   * counted in `requests` or `request_bytes`, so billing can leave them
   * out.
   */
  "requests_rejected",
  ...verifiedMeters,
] as const;

export const Meter = Schema.Literals(meters);
export type Meter = typeof Meter.Type;

/** A meter's total for an hour: never less than nothing. */
export const MeterCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * An hour's totals by meter name. Keyed by any string, not by `Meter`: a
 * record keyed by a checked key drops entries whose key does not match
 * rather than failing, and a meter the reader does not know yet is still a
 * total to keep.
 */
export const MeterTotals = Schema.Record(Schema.String, MeterCount);
export type MeterTotals = typeof MeterTotals.Type;
