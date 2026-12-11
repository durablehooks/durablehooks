/**
 * The error for a sender's webhook to an environment whose workspace has
 * used its allowance (docs/billing.md, "Refused"): refused before anything
 * is stored or counted, so a refused webhook cannot raise the count that
 * refused it, until `until`.
 *
 * `until` is milliseconds since the epoch, not a `DateTime`: the error
 * crosses from the environment's object to ingest as plain data, by
 * structured clone, and a class instance does not survive that. Ingest
 * answers 429 with a `Retry-After` from it.
 */
import { Schema } from "effect";

export class AllowanceReached extends Schema.TaggedError<AllowanceReached>()(
  "AllowanceReached",
  {
    /** When webhooks are taken again: milliseconds since the epoch. */
    until: Schema.Int,
  },
) {}
