/**
 * The use cases for API keys: issue one, list an environment's, revoke one,
 * and turn a secret a request carries into the key holder it stands for.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import * as ApiKey from "../domain/ApiKey.ts";
import { KeyHolder, type Principal } from "../domain/Principal.ts";
import type { DisplayName } from "../domain/Workspace.ts";
import { Access, type Forbidden } from "./Access.ts";
import { ApiKeyRepository } from "./ApiKeyRepository.ts";

/**
 * A key just issued, with the only copy of its secret there will ever be.
 * The secret is redacted, so a log or a trace that shows this value shows a
 * placeholder; its JSON encoding is the secret itself, which is how it
 * reaches the person who asked for it.
 */
export class IssuedApiKey extends Schema.Class<IssuedApiKey>(
  "@durablehooks/tenancy/IssuedApiKey",
)({
  key: ApiKey.ApiKey,
  secret: Schema.Redacted(Schema.String),
}) {}

export class ApiKeyNotFound extends Schema.TaggedError<ApiKeyNotFound>()(
  "ApiKeyNotFound",
  { id: ApiKey.ApiKeyId },
) {}

export class ApiKeys extends Context.Service<
  ApiKeys,
  {
    /**
     * Issues a key for an environment. Only a person in the environment's
     * workspace can: a key cannot issue keys.
     */
    readonly issue: (
      principal: Principal,
      input: {
        readonly environmentId: EnvironmentId;
        readonly name: DisplayName;
      },
    ) => Effect.Effect<IssuedApiKey, Forbidden | PersistenceError>;

    /** An environment's keys, newest first, revoked ones included. */
    readonly list: (
      principal: Principal,
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      ReadonlyArray<ApiKey.ApiKey>,
      Forbidden | PersistenceError
    >;

    /**
     * Revokes a key, at once and for good. Revoking twice is not an error,
     * and keeps the first time.
     */
    readonly revoke: (
      principal: Principal,
      input: {
        readonly environmentId: EnvironmentId;
        readonly keyId: ApiKey.ApiKeyId;
      },
    ) => Effect.Effect<
      ApiKey.ApiKey,
      ApiKeyNotFound | Forbidden | PersistenceError
    >;

    /**
     * The key holder a secret stands for, or `None` if no key has it or the
     * key was revoked. Recording the use never fails the request it serves.
     */
    readonly authenticate: (
      secret: Redacted.Redacted,
    ) => Effect.Effect<Option.Option<KeyHolder>, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/ApiKeys") {
  static readonly layer = Layer.effect(
    ApiKeys,
    Effect.gen(function* () {
      const access = yield* Access;
      const keys = yield* ApiKeyRepository;
      const random = yield* SecureRandom.SecureRandom;
      const digest = yield* Digest.Digest;
      const withRandom = Effect.provideService(
        SecureRandom.SecureRandom,
        random,
      );
      const hash = (secret: Redacted.Redacted) =>
        ApiKey.hashSecret(secret).pipe(
          Effect.provideService(Digest.Digest, digest),
        );

      const issue = Effect.fn("ApiKeys.issue")(function* (
        principal: Principal,
        input: {
          readonly environmentId: EnvironmentId;
          readonly name: DisplayName;
        },
      ) {
        yield* access.toManageEnvironment(principal, input.environmentId);
        const secret = yield* withRandom(ApiKey.generateSecret);
        const key = ApiKey.ApiKey.issue({
          id: yield* withRandom(ApiKey.generateId),
          environmentId: input.environmentId,
          name: input.name,
          secret,
          at: yield* DateTime.now,
        });
        yield* keys.add(key, yield* hash(secret));
        return new IssuedApiKey({ key, secret });
      });

      const list = Effect.fn("ApiKeys.list")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
      ) {
        yield* access.toManageEnvironment(principal, environmentId);
        return yield* keys.listByEnvironment(environmentId);
      });

      const revoke = Effect.fn("ApiKeys.revoke")(function* (
        principal: Principal,
        input: {
          readonly environmentId: EnvironmentId;
          readonly keyId: ApiKey.ApiKeyId;
        },
      ) {
        yield* access.toManageEnvironment(principal, input.environmentId);
        const found = yield* keys.findById(input.keyId);
        // A key of another environment is not this environment's to revoke.
        if (
          Option.isNone(found) ||
          found.value.environmentId !== input.environmentId
        ) {
          return yield* new ApiKeyNotFound({ id: input.keyId });
        }
        const revoked = yield* keys.revoke(input.keyId, yield* DateTime.now);
        if (Option.isNone(revoked)) {
          return yield* new ApiKeyNotFound({ id: input.keyId });
        }
        return revoked.value;
      });

      const authenticate = Effect.fn("ApiKeys.authenticate")(function* (
        secret: Redacted.Redacted,
      ) {
        if (!ApiKey.isSecret(Redacted.value(secret))) {
          return Option.none<KeyHolder>();
        }
        const found = yield* keys.findBySecretHash(yield* hash(secret));
        if (Option.isNone(found) || found.value.isRevoked) {
          return Option.none<KeyHolder>();
        }
        const key = found.value;
        const now = yield* DateTime.now;
        if (key.shouldRecordUse(now)) {
          yield* keys
            .recordUse(key.id, now)
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("could not record an API key's use", error),
              ),
            );
        }
        return Option.some(
          new KeyHolder({ keyId: key.id, environmentId: key.environmentId }),
        );
      });

      return ApiKeys.of({ issue, list, revoke, authenticate });
    }),
  );
}
