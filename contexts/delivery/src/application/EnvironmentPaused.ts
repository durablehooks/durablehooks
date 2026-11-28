/**
 * The error for a webhook sent to a paused environment: it accepts none
 * until it is resumed. Nothing was stored, so a sender that tries again
 * later is not refused then.
 *
 * It carries nothing: it crosses from the environment's object to ingest
 * as plain data, by structured clone, and nobody refused needs to know
 * since when.
 */
import { Schema } from "effect";

export class EnvironmentPaused extends Schema.TaggedError<EnvironmentPaused>()(
  "EnvironmentPaused",
  {},
) {}
