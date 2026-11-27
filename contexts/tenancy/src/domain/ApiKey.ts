/**
 * An API key lets a program act in one environment: a deploy pipeline, a
 * script, an agent. It never reaches another environment, and it cannot
 * manage keys or workspaces.
 *
 * The secret is shown once, when the key is created. Only its SHA-256 hash
 * is stored, so the stored record cannot be used to act as the key.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { DateTime, Duration, Effect, Redacted, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { DisplayName } from "./Workspace.ts";

const prefixed = PrefixedId.prefix("key");

export const ApiKeyId = prefixed.schema.pipe(Schema.brand("ApiKeyId"));
export type ApiKeyId = typeof ApiKeyId.Type;

export const generateId = prefixed.generate(ApiKeyId);

/** Every secret starts with this, which is how one is told from a session. */
export const secretPrefix = "dh_";

/** How much of a secret is kept in the clear, to recognise a key by. */
const hintLength = secretPrefix.length + 6;

/**
 * A use is recorded at most this often, so a busy key does not turn every
 * read of the API into a write.
 */
export const useRecordedEvery = Duration.minutes(1);

/** Whether a bearer token is shaped like an API key. */
export const isSecret = (token: string): boolean =>
  token.startsWith(secretPrefix);

/** A new secret: the prefix, then 32 random bytes as base64url. */
export const generateSecret: Effect.Effect<
  Redacted.Redacted,
  never,
  SecureRandom.SecureRandom
> = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(32);
  return Redacted.make(`${secretPrefix}${Base64Url.encode(bytes)}`);
});

/** The form a secret is stored and looked up in. */
export const hashSecret = (
  secret: Redacted.Redacted,
): Effect.Effect<string, never, Digest.Digest> =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    return yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(Redacted.value(secret)),
    );
  });

export class ApiKey extends Schema.Class<ApiKey>(
  "@durablehooks/tenancy/ApiKey",
)({
  id: ApiKeyId,
  environmentId: EnvironmentId,
  name: DisplayName,
  /** The start of the secret, to tell keys apart. Not enough to use one. */
  hint: Schema.String,
  createdAt: Schema.DateTimeUtc,
  /** Accurate to `useRecordedEvery`. */
  lastUsedAt: Schema.NullOr(Schema.DateTimeUtc),
  revokedAt: Schema.NullOr(Schema.DateTimeUtc),
}) {
  static issue(input: {
    readonly id: ApiKeyId;
    readonly environmentId: EnvironmentId;
    readonly name: DisplayName;
    readonly secret: Redacted.Redacted;
    readonly at: DateTime.Utc;
  }): ApiKey {
    return new ApiKey({
      id: input.id,
      environmentId: input.environmentId,
      name: input.name,
      hint: Redacted.value(input.secret).slice(0, hintLength),
      createdAt: input.at,
      lastUsedAt: null,
      revokedAt: null,
    });
  }

  get isRevoked(): boolean {
    return this.revokedAt !== null;
  }

  /** Whether a use at this time is worth a write. */
  shouldRecordUse(now: DateTime.Utc): boolean {
    return (
      this.lastUsedAt === null ||
      Duration.isGreaterThanOrEqualTo(
        DateTime.distance(this.lastUsedAt, now),
        useRecordedEvery,
      )
    );
  }

  used(now: DateTime.Utc): ApiKey {
    return new ApiKey({ ...this, lastUsedAt: now });
  }

  /** Revoking twice keeps the first time. */
  revoked(now: DateTime.Utc): ApiKey {
    return this.isRevoked ? this : new ApiKey({ ...this, revokedAt: now });
  }
}
