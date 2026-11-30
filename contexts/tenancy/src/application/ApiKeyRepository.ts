/**
 * The port to where API keys are kept. A key's secret never passes through
 * it: only the hash the secret is looked up by.
 *
 * A key changes in two ways, each with its own method that writes only what
 * it changes. A use and a revocation can arrive at once from two Workers,
 * and the store holds no transaction across a read and a write: storing the
 * whole key as one caller last read it would let a use recorded just after
 * a revocation bring the key back.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { ApiKey, ApiKeyId } from "../domain/ApiKey.ts";

export class ApiKeyRepository extends Context.Service<
  ApiKeyRepository,
  {
    readonly add: (
      key: ApiKey,
      secretHash: string,
    ) => Effect.Effect<void, PersistenceError>;

    readonly findBySecretHash: (
      secretHash: string,
    ) => Effect.Effect<Option.Option<ApiKey>, PersistenceError>;

    readonly findById: (
      id: ApiKeyId,
    ) => Effect.Effect<Option.Option<ApiKey>, PersistenceError>;

    /**
     * Keys whose hint starts with `hint`, newest first, revoked ones
     * included, up to `limit`. What an operator pastes from a list of keys,
     * where the hint is all of a secret anyone is shown.
     */
    readonly findByHint: (
      hint: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<ApiKey>, PersistenceError>;

    /** An environment's keys, newest first, revoked ones included. */
    readonly listByEnvironment: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<ApiKey>, PersistenceError>;

    /** Records that the key was used at this time. Nothing else changes. */
    readonly recordUse: (
      id: ApiKeyId,
      at: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Revokes the key at this time, unless it already was: revoking twice
     * keeps the first time. Gives the key as it is stored afterwards, or
     * `None` if there is no such key.
     */
    readonly revoke: (
      id: ApiKeyId,
      at: DateTime.Utc,
    ) => Effect.Effect<Option.Option<ApiKey>, PersistenceError>;

    /** Removes every key of an environment, revoked or not. */
    readonly removeByEnvironment: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/ApiKeyRepository") {}
