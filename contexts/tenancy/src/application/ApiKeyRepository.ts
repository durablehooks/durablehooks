/**
 * The port to where API keys are kept. A key's secret never passes through
 * it: only the hash the secret is looked up by.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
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

    /** An environment's keys, newest first, revoked ones included. */
    readonly listByEnvironment: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<ApiKey>, PersistenceError>;

    /** Stores a key as it now is: its last use and its revocation. */
    readonly save: (key: ApiKey) => Effect.Effect<void, PersistenceError>;

    /** Removes every key of an environment, revoked or not. */
    readonly removeByEnvironment: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/ApiKeyRepository") {}
