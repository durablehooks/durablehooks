/**
 * The facts the signatures context records in an environment's change log,
 * each written in the same transaction as the change it records.
 *
 * They name a secret by its kind, its name and its last four characters,
 * as a person is shown it, and never carry the secret: the change log is
 * sent to every watcher (`dh tail`, the dashboard).
 */
import { Schema } from "effect";
import { SecretKind } from "./SecretRecord.ts";

/**
 * A secret was set where there was none, or replaced with nothing of the
 * old one kept. A destination's first secret, made the first time it was
 * needed, is set too.
 */
export class SecretSet extends Schema.TaggedClass<SecretSet>()("SecretSet", {
  kind: SecretKind,
  name: Schema.String,
  lastFour: Schema.String,
  occurredAt: Schema.DateTimeUtc,
}) {}

/**
 * A secret was rolled: a new one replaced it, and the old one is accepted
 * until `previousUntil`, or not at all when it is `null`.
 */
export class SecretRolled extends Schema.TaggedClass<SecretRolled>()(
  "SecretRolled",
  {
    kind: SecretKind,
    name: Schema.String,
    lastFour: Schema.String,
    previousLastFour: Schema.String,
    previousUntil: Schema.NullOr(Schema.DateTimeUtc),
    occurredAt: Schema.DateTimeUtc,
  },
) {}

/** A source's secrets were removed, the current one and any previous. */
export class SecretRemoved extends Schema.TaggedClass<SecretRemoved>()(
  "SecretRemoved",
  {
    kind: SecretKind,
    name: Schema.String,
    /** The current secret's, as it was. */
    lastFour: Schema.String,
    occurredAt: Schema.DateTimeUtc,
  },
) {}

export const SecretEvent = Schema.Union([
  SecretSet,
  SecretRolled,
  SecretRemoved,
]);
export type SecretEvent = typeof SecretEvent.Type;
