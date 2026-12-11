/**
 * The error for a sender's webhook whose verdict would hold it, to an
 * environment told not to keep held webhooks for now (docs/billing.md,
 * "Held webhooks not stored"): nothing was stored or counted. Ingest
 * answers it with a held webhook's status and message, and no request's
 * identifier, since none was kept.
 *
 * It carries nothing: it crosses to ingest as plain data.
 */
import { Schema } from "effect";

export class HeldNotKept extends Schema.TaggedError<HeldNotKept>()(
  "HeldNotKept",
  {},
) {}
