/**
 * `SecretRepository` on the environment database: the `secrets` table.
 *
 * A change is one transaction: it checks the name's newest version is still
 * the one the caller read; keeping the current one, deletes what is no
 * longer accepted and the rows the caller names as repeating the new
 * secret (each by its version and sealed bytes, so a row stored again
 * under a reused version is not one of them: the change is then refused),
 * then ends the current one if it is still there; keeping nothing,
 * deletes every secret of the name, previous ones included; adds the new
 * one and writes its events to the change log. A write that finds a newer
 * version does none of it. Every read is of one kind and name, by the
 * table's key (`readQuery`), except the
 * list and the read of rows to re-encrypt, which read the whole table: an
 * environment has a secret per source and destination, a few at most per
 * name. Re-encrypting a row writes it only over the bytes it read, by its
 * key and its nonce, ciphertext and key version, a statement of nine
 * values.
 */
import {
  type SecretChange,
  SecretRepository,
  type SecretResealing,
} from "@durablehooks/signatures/application/SecretRepository";
import { SecretEvent } from "@durablehooks/signatures/domain/SecretEvent";
import {
  type SecretKind,
  SecretRecord,
  type StoredSecret,
} from "@durablehooks/signatures/domain/SecretRecord";
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  or,
} from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { changeLog, routing, secrets } from "./schema.ts";

const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(SecretEvent));

const decodeRecord = Schema.decodeUnknownEffect(
  Schema.Struct({
    kind: Schema.Literals(["source", "destination"]),
    name: Schema.String,
    version: Schema.Int,
    lastFour: Schema.String,
    setAt: Schema.DateTimeUtcFromMillis,
    setBy: Schema.String,
    acceptedUntil: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  }),
);

const decodeLatest = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ latest: Schema.NullOr(Schema.Int) })),
);

/** The columns of a record, without the sealed secret. */
const recordColumns = {
  kind: secrets.kind,
  name: secrets.name,
  version: secrets.version,
  lastFour: secrets.lastFour,
  setAt: secrets.setAt,
  setBy: secrets.setBy,
  acceptedUntil: secrets.acceptedUntil,
};

/** Accepted at `at`: the current one, or one that ends after it. */
const acceptedAt = (at: DateTime.Utc) =>
  or(
    isNull(secrets.acceptedUntil),
    gt(secrets.acceptedUntil, DateTime.toEpochMillis(at)),
  );

const ofName = (kind: SecretKind, name: string) =>
  and(eq(secrets.kind, kind), eq(secrets.name, name));

/**
 * The one row holding `stored` as it was read: its version and its sealed
 * bytes, as a re-encryption matches its row. The nonce is new for every
 * sealing, so a secret stored again under a version used before is
 * another row.
 */
const sameRow = (kind: SecretKind, name: string, stored: StoredSecret) =>
  and(
    ofName(kind, name),
    eq(secrets.version, stored.record.version),
    eq(secrets.keyVersion, stored.sealed.keyVersion),
    eq(secrets.nonce, stored.sealed.nonce),
    eq(secrets.ciphertext, stored.sealed.ciphertext),
  );

/**
 * One name's secrets accepted at `at`, newest first: the current one is
 * always the newest. By the table's key. Exported for the test of its plan.
 */
export const readQuery = (
  db: Database["Service"],
  kind: SecretKind,
  name: string,
  at: DateTime.Utc,
) =>
  db
    .select()
    .from(secrets)
    .where(and(ofName(kind, name), acceptedAt(at)))
    .orderBy(desc(secrets.version));

/** The name's newest version still stored. By the table's key. */
export const latestQuery = (
  db: Pick<Database["Service"], "select">,
  kind: SecretKind,
  name: string,
) =>
  db
    .select({ latest: max(secrets.version) })
    .from(secrets)
    .where(ofName(kind, name));

const toRecord = (row: unknown) =>
  Effect.map(decodeRecord(row), (fields) => new SecretRecord(fields));

export const layer = Layer.effect(
  SecretRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const read = Effect.fn("SecretRepository.read")(function* (
      kind: SecretKind,
      name: string,
      at: DateTime.Utc,
    ) {
      // One transaction, so the rows and the newest version are of one
      // moment: a write between the two would let a change commit over a
      // list it did not read. Each statement takes the database alone, and
      // a call can yield between two, letting another call's write in.
      const { rows, latestRows } = yield* db.transaction((tx) =>
        Effect.all({
          rows: readQuery(tx, kind, name, at),
          latestRows: latestQuery(tx, kind, name),
        }),
      );
      const [latest] = yield* decodeLatest(latestRows);
      const inForce = yield* Effect.forEach(rows, (row) =>
        Effect.map(toRecord(row), (record) => ({
          record,
          sealed: {
            ciphertext: row.ciphertext,
            nonce: row.nonce,
            keyVersion: row.keyVersion,
          },
        })),
      );
      return { inForce, latestVersion: latest?.latest ?? 0 };
    }, failAs("SecretRepository.read"));

    const write = Effect.fn("SecretRepository.write")(function* (
      change: SecretChange,
    ) {
      const { kind, name, at, add } = change;
      const logRows = yield* ChangeLog.rows(change.events, {
        encode: encodeEvent,
        subjectId: (event) => `${event.kind}/${event.name}`,
      });
      return yield* db.transaction((tx) =>
        Effect.gen(function* () {
          // Provider registration and encryption both yield. Check the
          // reservation here so even a replacement with the same name
          // and preset cannot inherit the old hook's signing key.
          if (change.reservationVersion !== undefined) {
            const [current] = yield* tx
              .select({ version: routing.version })
              .from(routing)
              .where(eq(routing.id, 1));
            if (current?.version !== change.reservationVersion) return false;
          }
          const [latest] = yield* decodeLatest(
            yield* latestQuery(tx, kind, name),
          );
          if ((latest?.latest ?? 0) !== change.expectedVersion) {
            return false;
          }
          // What the change drops must be the very rows it compared: a
          // version is used again once a name's secrets were all removed,
          // so one stored meanwhile under the same newest version may hold
          // another secret. Checked before anything is written, so a
          // refusal changes nothing, as a moved version's does. Three at
          // most, each its own statement of a few values.
          for (const dropped of change.drop) {
            const still = yield* tx
              .select({ version: secrets.version })
              .from(secrets)
              .where(sameRow(kind, name, dropped));
            if (still.length === 0) {
              return false;
            }
          }
          if (Option.isSome(change.currentUntil)) {
            // What is no longer accepted is never read again.
            yield* tx
              .delete(secrets)
              .where(
                and(
                  ofName(kind, name),
                  isNotNull(secrets.acceptedUntil),
                  lte(secrets.acceptedUntil, DateTime.toEpochMillis(at)),
                ),
              );
            // The new secret repeated: deleted before the current one is
            // ended, so a repeated current one is not kept at all.
            for (const dropped of change.drop) {
              yield* tx.delete(secrets).where(sameRow(kind, name, dropped));
            }
            yield* tx
              .update(secrets)
              .set({
                acceptedUntil: DateTime.toEpochMillis(
                  change.currentUntil.value,
                ),
              })
              .where(and(ofName(kind, name), isNull(secrets.acceptedUntil)));
          } else {
            // Kept nothing: the new one is the only one, so a previous one
            // an earlier roll kept (one found leaked, say) goes too.
            yield* tx.delete(secrets).where(ofName(kind, name));
          }
          yield* tx.insert(secrets).values({
            kind,
            name,
            version: add.record.version,
            ciphertext: add.sealed.ciphertext,
            nonce: add.sealed.nonce,
            keyVersion: add.sealed.keyVersion,
            lastFour: add.record.lastFour,
            setAt: DateTime.toEpochMillis(add.record.setAt),
            setBy: add.record.setBy,
            acceptedUntil: null,
          });
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
          return true;
        }),
      );
    }, failAs("SecretRepository.write"));

    const remove = Effect.fn("SecretRepository.remove")(function* (
      kind: SecretKind,
      name: string,
      events: ReadonlyArray<SecretEvent>,
    ) {
      const logRows = yield* ChangeLog.rows(events, {
        encode: encodeEvent,
        subjectId: (event) => `${event.kind}/${event.name}`,
      });
      return yield* db.transaction((tx) =>
        Effect.gen(function* () {
          const removed = yield* tx
            .delete(secrets)
            .where(ofName(kind, name))
            .returning({ version: secrets.version });
          if (removed.length > 0) {
            yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
              tx.insert(changeLog).values(run),
            );
          }
          return removed.length;
        }),
      );
    }, failAs("SecretRepository.remove"));

    const list = Effect.fn("SecretRepository.list")(function* (
      at: DateTime.Utc,
    ) {
      const rows = yield* db
        .select(recordColumns)
        .from(secrets)
        .where(acceptedAt(at));
      return yield* Effect.forEach(rows, toRecord);
    }, failAs("SecretRepository.list"));

    const sealedOtherwise = Effect.fn("SecretRepository.sealedOtherwise")(
      function* (keyVersion: number) {
        const rows = yield* db
          .select()
          .from(secrets)
          .where(ne(secrets.keyVersion, keyVersion));
        return yield* Effect.forEach(rows, (row) =>
          Effect.map(toRecord(row), (record) => ({
            record,
            sealed: {
              ciphertext: row.ciphertext,
              nonce: row.nonce,
              keyVersion: row.keyVersion,
            },
          })),
        );
      },
      failAs("SecretRepository.sealedOtherwise"),
    );

    const reseal = Effect.fn("SecretRepository.reseal")(function* (
      resealing: SecretResealing,
    ) {
      const { kind, name, version, from, to } = resealing;
      const changed = yield* db
        .update(secrets)
        .set({
          ciphertext: to.ciphertext,
          nonce: to.nonce,
          keyVersion: to.keyVersion,
        })
        .where(
          and(
            ofName(kind, name),
            eq(secrets.version, version),
            eq(secrets.keyVersion, from.keyVersion),
            eq(secrets.nonce, from.nonce),
            eq(secrets.ciphertext, from.ciphertext),
          ),
        )
        .returning({ version: secrets.version });
      return changed.length > 0;
    }, failAs("SecretRepository.reseal"));

    return SecretRepository.of({
      read,
      write,
      remove,
      list,
      sealedOtherwise,
      reseal,
    });
  }),
);
