/**
 * `Ledger` on D1, through Drizzle, in the tables of `migrations/`.
 *
 * The same upsert reserves the notification and excludes other writers
 * to its thread. Reading the parent after the claim prevents two first
 * messages racing. Only a matching token may release or settle a claim.
 *
 * The same statements run on SQLite in memory in the tests (`test/Memory.ts`).
 */
import type { EmptyRelations } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors";
import type { QueryEffectHKTBase } from "drizzle-orm/effect-core/query-effect";
import type { SQLiteEffectDatabase } from "drizzle-orm/sqlite-core/effect";
import {
  Array as Arr,
  Clock,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import {
  type Claim,
  Ledger,
  LedgerError,
  lease,
  type Posted,
  Thread,
} from "../Ledger.ts";

/** How a query's Effect is typed, on every Effect SQLite driver of Drizzle. */
interface QueryEffect extends QueryEffectHKTBase {
  readonly error: EffectDrizzleQueryError;
  readonly context: never;
}

/** The ledger's database: D1 deployed, SQLite in memory in the tests. */
export type LedgerDatabase = SQLiteEffectDatabase<
  QueryEffect,
  unknown,
  EmptyRelations
>;

const leaseMillis = Duration.toMillis(lease);

/** A failed statement, as the ledger's error. */
const failing =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(
      effect,
      (cause) =>
        new LedgerError({
          operation,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    );

// Our own rows failing to decode is a broken invariant: a defect.
const decodeThreads = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      ts: Schema.String,
      attempt: Schema.NullOr(Schema.Int),
      recovered: Schema.Literals([0, 1]),
    }),
  ),
);

const make = (db: LedgerDatabase) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;

    const claim = Effect.fn("Ledger.claim")(function* (
      key: string,
      threadKey?: string,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const leaseUntilMillis = now + leaseMillis;
      const token = yield* random.uuidV4();
      // New, or an earlier claim on it expired without posting.
      const taken = yield* db
        .all(
          sql`insert into notifications (key, claim, lease_until, thread_key)
            select ${key}, ${token}, ${leaseUntilMillis}, ${threadKey ?? null}
            where not exists (
              select 1 from notifications
              where thread_key = ${threadKey ?? null} and lease_until > ${now}
            )
            on conflict (key) do update set
              claim = excluded.claim, lease_until = excluded.lease_until,
              thread_key = excluded.thread_key
            where notifications.sent_at is null
              and notifications.lease_until <= ${now}
            returning claim`,
        )
        .pipe(failing("Ledger.claim"));
      if (Arr.isReadonlyArrayNonEmpty(taken)) {
        return { token, leaseUntilMillis } satisfies Claim;
      }
      // Released since, it is busy for now: a retry will claim it.
      const sent = yield* db
        .all(
          sql`select 1 from notifications
            where key = ${key} and sent_at is not null`,
        )
        .pipe(failing("Ledger.claim"));
      return Arr.isReadonlyArrayNonEmpty(sent) ? "sent" : "busy";
    });

    const release = Effect.fn("Ledger.release")(function* (
      key: string,
      token: string,
    ) {
      yield* db
        .run(
          sql`delete from notifications
            where key = ${key} and claim = ${token} and sent_at is null`,
        )
        .pipe(failing("Ledger.release"));
    });

    const thread = Effect.fn("Ledger.thread")(function* (key: string) {
      const rows = yield* db
        .all(
          sql`select thread_ts as ts, attempt, recovered from notifications
          where thread_key = ${key} and thread_ts is not null
          order by attempt desc limit 1`,
        )
        .pipe(failing("Ledger.thread"));
      return Option.map(
        Arr.head(decodeThreads(rows)),
        (row) => new Thread({ ...row, recovered: row.recovered === 1 }),
      );
    });

    const forget = Effect.fn("Ledger.forget")(function* (
      key: string,
      ts: string,
    ) {
      yield* db
        .run(
          sql`update notifications set thread_ts = null
        where thread_key = ${key} and thread_ts = ${ts}`,
        )
        .pipe(failing("Ledger.forget"));
    });

    const sent = Effect.fn("Ledger.sent")(function* (
      key: string,
      token: string,
      post?: Posted,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const parent = post?.thread;
      // A reply may settle after its lease expired and another delivery
      // discovered the parent was deleted. Keep the sent mark, but only
      // copy a parent still present at the time of this very write.
      const timestamp =
        post?.kind === "reply"
          ? sql`(select live.thread_ts from notifications as live
              where live.thread_key = notifications.thread_key
                and live.thread_ts = ${post.thread.ts} limit 1)`
          : (parent?.ts ?? null);
      yield* db
        .run(
          sql`update notifications set
              sent_at = ${now}, lease_until = null,
              thread_ts = ${timestamp},
              attempt = ${parent?.attempt ?? null},
              recovered = ${parent?.recovered ? 1 : 0}
            where key = ${key} and claim = ${token} and sent_at is null`,
        )
        .pipe(failing("Ledger.sent"));
    });

    return Ledger.of({ claim, release, thread, forget, sent });
  });

/** The ledger on this database. */
export const layer = (db: LedgerDatabase): Layer.Layer<Ledger> =>
  Layer.effect(Ledger, make(db)).pipe(
    Layer.provide(SecureRandom.layerWebCrypto),
  );
