/**
 * `CooldownRepository` on the control database: the `notice_cooldowns`
 * table, what the notifier has said of each finding. Every method is one
 * statement, since D1 holds no transaction, and each is harmless to run
 * again.
 *
 * Saying a finding is an upsert that keeps when it was first said. A list
 * of keys to forget is sent as one JSON value, read with `json_each`, as
 * the directory's reads by a list are: D1 binds at most 100 values to a
 * statement.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { CooldownRepository } from "@durablehooks/notices/application/CooldownRepository";
import { CooldownEntry } from "@durablehooks/notices/domain/Cooldown";
import { Check } from "@durablehooks/notices/domain/Found";
import { asc, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { noticeCooldowns } from "./schema.ts";

const Row = Schema.Struct({
  key: Schema.NonEmptyString,
  checkName: Check,
  firstAt: Schema.DateTimeUtcFromMillis,
  lastAt: Schema.DateTimeUtcFromMillis,
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

export const layer = Layer.effect(
  CooldownRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const list = Effect.gen(function* () {
      const rows = yield* db
        .select()
        .from(noticeCooldowns)
        .orderBy(asc(noticeCooldowns.key));
      return (yield* decodeRows(rows)).map(
        ({ checkName, ...row }) =>
          new CooldownEntry({ ...row, check: checkName }),
      );
    }).pipe(
      failAs("CooldownRepository.list"),
      Effect.withSpan("CooldownRepository.list"),
    );

    const said = Effect.fn("CooldownRepository.said")(function* (input: {
      readonly key: string;
      readonly check: Check;
      readonly at: DateTime.Utc;
    }) {
      const at = DateTime.toEpochMillis(input.at);
      yield* db
        .insert(noticeCooldowns)
        .values({
          key: input.key,
          checkName: input.check,
          firstAt: at,
          lastAt: at,
        })
        .onConflictDoUpdate({
          target: noticeCooldowns.key,
          // When it was first said stays; the check is the key's own.
          set: { lastAt: at },
        });
    }, failAs("CooldownRepository.said"));

    const forget = Effect.fn("CooldownRepository.forget")(function* (
      keys: ReadonlyArray<string>,
    ) {
      if (keys.length === 0) {
        return;
      }
      yield* db
        .delete(noticeCooldowns)
        .where(
          sql`${noticeCooldowns.key} IN (SELECT value FROM json_each(${JSON.stringify(keys)}))`,
        );
    }, failAs("CooldownRepository.forget"));

    return CooldownRepository.of({ list, said, forget });
  }),
);
