/**
 * A report that could not be recorded, as the ledger keeps it: the queue
 * gave up on it, and the meter Worker took it off the dead-letter queue.
 * Kept so the control plane can say that reporting is failing. Nothing is
 * lost by it: the object still holds the hours, and sends them again.
 *
 * It is the message as it arrived, as text, since one that could not be
 * recorded may not decode either. A report holds only counts, so keeping
 * it breaks no rule of what operators see.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { MeterCount } from "./Meter.ts";

export class DeadLetter extends Schema.Class<DeadLetter>(
  "@durablehooks/usage/DeadLetter",
)({
  /** The queue's identifier of the message: kept twice, it is kept once. */
  id: Schema.NonEmptyString,
  /** When it was kept. */
  at: Schema.DateTimeUtc,
  /** The environment it came from, if that could be read from it. */
  environmentId: Schema.NullOr(EnvironmentId),
  reason: Schema.String,
  message: Schema.String,
}) {}

/** The newest dead letters, and how many are kept in all. */
export class DeadLetters extends Schema.Class<DeadLetters>(
  "@durablehooks/usage/DeadLetters",
)({
  total: MeterCount,
  /** Newest first. */
  recent: Schema.Array(DeadLetter),
}) {}
