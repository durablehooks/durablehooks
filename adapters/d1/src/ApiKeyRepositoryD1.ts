/**
 * `ApiKeyRepository` on the control database.
 *
 * A use and a revocation each write their own column and nothing else, in
 * one statement, so neither can undo the other however they interleave
 * across Workers. A revocation keeps the time already stored, in SQL
 * (`coalesce`), not by reading the row first.
 *
 * Keys are found by the start of their hint for the control plane's find,
 * as a range over the hint's index.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { ApiKeyRepository } from "@durablehooks/tenancy/application/ApiKeyRepository";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { DisplayName } from "@durablehooks/tenancy/domain/Workspace";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { apiKeys } from "./schema.ts";

const Row = Schema.Struct({
  id: ApiKeyId,
  environmentId: EnvironmentId,
  name: DisplayName,
  hint: Schema.String,
  createdAt: Schema.DateTimeUtcFromMillis,
  lastUsedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  revokedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const toKeys = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map((row) => new ApiKey(row)),
  );

const millisOrNull = (time: DateTime.Utc | null): number | null =>
  time === null ? null : DateTime.toEpochMillis(time);

/**
 * The smallest text greater than every text that starts with `prefix`: the
 * prefix with its last character one higher. A range between the two reads
 * the hint's index, where `LIKE` would not (and would read `_`, which every
 * hint has, as a wildcard).
 */
const pastPrefix = (prefix: string): string =>
  prefix.slice(0, -1) +
  String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);

export const layer = Layer.effect(
  ApiKeyRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const add = Effect.fn("ApiKeyRepository.add")(function* (
      key: ApiKey,
      secretHash: string,
    ) {
      yield* db.insert(apiKeys).values({
        id: key.id,
        environmentId: key.environmentId,
        name: key.name,
        hint: key.hint,
        secretHash,
        createdAt: DateTime.toEpochMillis(key.createdAt),
        lastUsedAt: millisOrNull(key.lastUsedAt),
        revokedAt: millisOrNull(key.revokedAt),
      });
    }, failAs("ApiKeyRepository.add"));

    const findBySecretHash = Effect.fn("ApiKeyRepository.findBySecretHash")(
      function* (secretHash: string) {
        const rows = yield* db
          .select()
          .from(apiKeys)
          .where(eq(apiKeys.secretHash, secretHash))
          .limit(1);
        return Option.fromNullishOr((yield* toKeys(rows))[0]);
      },
      failAs("ApiKeyRepository.findBySecretHash"),
    );

    const findById = Effect.fn("ApiKeyRepository.findById")(function* (
      id: ApiKeyId,
    ) {
      const rows = yield* db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.id, id))
        .limit(1);
      return Option.fromNullishOr((yield* toKeys(rows))[0]);
    }, failAs("ApiKeyRepository.findById"));

    const findByHint = Effect.fn("ApiKeyRepository.findByHint")(function* (
      hint: string,
      limit: number,
    ) {
      if (hint === "") {
        return [];
      }
      const rows = yield* db
        .select()
        .from(apiKeys)
        .where(and(gte(apiKeys.hint, hint), lt(apiKeys.hint, pastPrefix(hint))))
        .orderBy(desc(apiKeys.id))
        .limit(limit);
      return yield* toKeys(rows);
    }, failAs("ApiKeyRepository.findByHint"));

    const listByEnvironment = Effect.fn("ApiKeyRepository.listByEnvironment")(
      function* (environmentId: EnvironmentId) {
        const rows = yield* db
          .select()
          .from(apiKeys)
          .where(eq(apiKeys.environmentId, environmentId))
          .orderBy(desc(apiKeys.id));
        return yield* toKeys(rows);
      },
      failAs("ApiKeyRepository.listByEnvironment"),
    );

    const recordUse = Effect.fn("ApiKeyRepository.recordUse")(function* (
      id: ApiKeyId,
      at: DateTime.Utc,
    ) {
      yield* db
        .update(apiKeys)
        .set({ lastUsedAt: DateTime.toEpochMillis(at) })
        .where(eq(apiKeys.id, id));
    }, failAs("ApiKeyRepository.recordUse"));

    const revoke = Effect.fn("ApiKeyRepository.revoke")(function* (
      id: ApiKeyId,
      at: DateTime.Utc,
    ) {
      const rows = yield* db
        .update(apiKeys)
        .set({
          revokedAt: sql`coalesce(${apiKeys.revokedAt}, ${DateTime.toEpochMillis(at)})`,
        })
        .where(eq(apiKeys.id, id))
        .returning();
      return Option.fromNullishOr((yield* toKeys(rows))[0]);
    }, failAs("ApiKeyRepository.revoke"));

    const removeByEnvironment = Effect.fn(
      "ApiKeyRepository.removeByEnvironment",
    )(function* (environmentId: EnvironmentId) {
      yield* db.delete(apiKeys).where(eq(apiKeys.environmentId, environmentId));
    }, failAs("ApiKeyRepository.removeByEnvironment"));

    return ApiKeyRepository.of({
      removeByEnvironment,
      add,
      findBySecretHash,
      findById,
      findByHint,
      listByEnvironment,
      recordUse,
      revoke,
    });
  }),
);
