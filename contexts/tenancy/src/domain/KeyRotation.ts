/**
 * What the control plane says of the secrets key (docs/signatures.md, "The
 * secrets key's life"): which versions the environment Worker runs with,
 * each by its fingerprint, and what one page of re-encrypting every
 * environment's secrets did.
 *
 * Only versions, fingerprints, counts and environment identifiers: never a
 * key, never a secret, its name or its last four, and nothing of a
 * destination. A fingerprint names a key without showing it, so an operator
 * can check the offline copy against the key the Worker read.
 *
 * This context does not know how a key is kept or what a fingerprint is
 * made of: it is told them by the store (`EnvironmentStore`), as text.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";

/** A version of the secrets key the Worker binds, and its fingerprint. */
export const KeyInUse = Schema.Struct({
  version: Schema.Int,
  /** `null` when the Worker could not read that key just now. */
  fingerprint: Schema.NullOr(Schema.String),
});
export type KeyInUse = typeof KeyInUse.Type;

/**
 * Why an environment could not be asked: its object did not answer
 * (`unreachable`), a key it needed could not be read (`key-unavailable`),
 * or its storage failed (`storage`). Each may be put right by asking again.
 */
export const NotAskedReason = Schema.Literals([
  "unreachable",
  "key-unavailable",
  "storage",
]);
export type NotAskedReason = typeof NotAskedReason.Type;

/** What one environment's object said it runs with. */
export const KeysAnswered = Schema.TaggedStruct("Answered", {
  /** The environment whose object was asked. */
  environmentId: EnvironmentId,
  /** The version new secrets are encrypted with. */
  sealing: Schema.Int,
  /** Every version bound, oldest first. */
  keys: Schema.Array(KeyInUse),
});

/** The directory has no environment, so there is nothing to ask yet. */
export const NoEnvironment = Schema.TaggedStruct("NoEnvironment", {});

/** Environments were asked, and none answered. */
export const KeysUnanswered = Schema.TaggedStruct("Unanswered", {
  asked: Schema.Int,
  /** Why the last one asked did not answer. */
  reason: NotAskedReason,
});

/** The keys the service runs with, as read through one environment. */
export const KeysInUse = Schema.Struct({
  /** How many environments the directory has: what a walk will ask. */
  environments: Schema.Int,
  reading: Schema.Union([KeysAnswered, NoEnvironment, KeysUnanswered]),
});
export type KeysInUse = typeof KeysInUse.Type;

/** An environment some of whose secrets did not decrypt, left as they were. */
export const UnreadableSecrets = Schema.Struct({
  environmentId: EnvironmentId,
  count: Schema.Int,
});
export type UnreadableSecrets = typeof UnreadableSecrets.Type;

/** An environment that could not be asked to re-encrypt, and why. */
export const NotAsked = Schema.Struct({
  environmentId: EnvironmentId,
  reason: NotAskedReason,
});
export type NotAsked = typeof NotAsked.Type;

/**
 * What one page of the walk did. Every environment of the page was asked
 * once; `asked` counts them all, a deleted one included (it holds nothing,
 * so it is done).
 */
export const ResealPage = Schema.Struct({
  asked: Schema.Int,
  /** Secrets now encrypted under the sealing version that were not. */
  resealed: Schema.Int,
  unreadable: Schema.Array(UnreadableSecrets),
  notAsked: Schema.Array(NotAsked),
  /** Pass as `after` for the next page. `null` on the last page. */
  next: Schema.NullOr(EnvironmentId),
});
export type ResealPage = typeof ResealPage.Type;
