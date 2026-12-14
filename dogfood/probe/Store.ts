/** Atomic ownership for a rotating OAuth credential and one-use receipts.
 * D1 never holds a plaintext token. Every changed enrollment has its own
 * row so a rollback cannot reintroduce a consumed refresh token. */
import type { EmptyRelations } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors";
import type { QueryEffectHKTBase } from "drizzle-orm/effect-core/query-effect";
import type { SQLiteEffectDatabase } from "drizzle-orm/sqlite-core/effect";
import { Clock, Effect, Redacted, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { refresh, type Settings } from "./Settings.ts";

interface Query extends QueryEffectHKTBase {
  readonly error: EffectDrizzleQueryError;
  readonly context: never;
}
export type Database = SQLiteEffectDatabase<Query, unknown, EmptyRelations>;
const bytes = new TextEncoder();
const hash = (value: string) =>
  crypto.subtle.digest("SHA-256", bytes.encode(value));
export const digest = (value: string) =>
  Effect.promise(async () =>
    Base64Url.encode(new Uint8Array(await hash(value))),
  );
const cipher = async (settings: Settings, enrollment: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    await hash(Redacted.value(settings.key)),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const additionalData = bytes.encode(
    JSON.stringify([
      enrollment,
      settings.environmentId,
      Redacted.value(settings.client),
    ]),
  );
  return (iv: Uint8Array<ArrayBuffer>) => ({
    algorithm: { name: "AES-GCM", iv, additionalData },
    key,
  });
};
const Credential = Schema.Array(
  Schema.Struct({ ciphertext: Schema.NullOr(Schema.String) }),
);

export const make = (db: Database) => {
  const claim = Effect.fn("ProbeStore.claim")(function* (settings: Settings) {
    const enrollment = yield* digest(Redacted.value(settings.seed));
    const nonce = crypto.randomUUID();
    const now = yield* Clock.currentTimeMillis;
    // A crash before saving a rotated credential must never trigger an
    // automatic second exchange. A new browser grant is the recovery.
    const rows =
      yield* db.all(sql`INSERT INTO credentials(enrollment, claim, busy_until)
      VALUES(${enrollment},${nonce},0)
      ON CONFLICT(enrollment) DO UPDATE SET claim=excluded.claim
      WHERE claim IS NULL AND busy_until<=${now}
      RETURNING ciphertext`);
    const [row] = yield* Schema.decodeUnknownEffect(Credential)(rows);
    if (!row) return yield* Effect.fail("busy" as const);
    const params = yield* Effect.tryPromise(() => cipher(settings, enrollment));
    const open = Effect.fn("ProbeStore.open")(function* (text: string) {
      const value = yield* Effect.fromResult(Base64Url.decode(text));
      const { algorithm, key } = params(value.slice(0, 12));
      const plain = yield* Effect.tryPromise(() =>
        crypto.subtle.decrypt(algorithm, key, value.slice(12)),
      );
      return Redacted.make(
        yield* Schema.decodeUnknownEffect(refresh)(
          new TextDecoder().decode(plain),
        ),
      );
    });
    const save = Effect.fn("ProbeStore.save")(function* (
      token: Redacted.Redacted<string>,
    ) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const { algorithm, key } = params(iv);
      const encrypted = yield* Effect.tryPromise(() =>
        crypto.subtle.encrypt(
          algorithm,
          key,
          bytes.encode(Redacted.value(token)),
        ),
      );
      const ciphertext = Base64Url.encode(
        new Uint8Array([...iv, ...new Uint8Array(encrypted)]),
      );
      const until = (yield* Clock.currentTimeMillis) + 90_000;
      const saved =
        yield* db.all(sql`UPDATE credentials SET ciphertext=${ciphertext},claim=NULL,busy_until=${until}
       WHERE enrollment=${enrollment} AND claim=${nonce} RETURNING 1`);
      if (!saved.length) return yield* Effect.fail("rotation" as const);
      return db.run(
        sql`UPDATE credentials SET busy_until=0 WHERE enrollment=${enrollment} AND ciphertext=${ciphertext}`,
      );
    });
    return {
      token:
        row.ciphertext === null ? settings.seed : yield* open(row.ciphertext),
      save,
    };
  });
  const expectEvent = Effect.fn("ProbeStore.expectEvent")(function* (
    event: string,
  ) {
    const now = yield* Clock.currentTimeMillis;
    yield* db.run(sql`DELETE FROM receipts WHERE expires_at<=${now}`);
    yield* db.run(
      sql`INSERT INTO receipts(event,expires_at) VALUES(${event},${now + 120_000})`,
    );
  });
  const received = Effect.fn("ProbeStore.received")(function* (
    event: string,
    request: string,
    delivery: string,
  ) {
    const rows =
      yield* db.all(sql`UPDATE receipts SET request=${request},delivery=${delivery}
    WHERE event=${event} AND expires_at>${yield* Clock.currentTimeMillis}
    AND (request IS NULL OR (request=${request} AND delivery=${delivery})) RETURNING 1`);
    return rows.length === 1;
  });
  const matches = Effect.fn("ProbeStore.matches")(function* (
    event: string,
    request: string,
    delivery: string,
  ) {
    const rows =
      yield* db.all(sql`SELECT 1 FROM receipts WHERE event=${event} AND request=${request}
    AND delivery=${delivery} AND expires_at>${yield* Clock.currentTimeMillis}`);
    return rows.length === 1;
  });
  return { claim, expectEvent, received, matches };
};
export type Store = ReturnType<typeof make>;
