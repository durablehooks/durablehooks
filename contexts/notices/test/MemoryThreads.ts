/**
 * `Threads` in memory, keeping its rows as `notice_threads` does
 * (`adapters/d1/src/ThreadsD1.ts`, tested on its own), for the use cases'
 * tests: a key opened on another message is moved, one already on this
 * message is left with its notes, and a note is added to every key of its
 * message. `failing` makes any of its methods fail, as an unreadable
 * database would.
 */
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { DateTime, Effect, Layer, Option, Ref } from "effect";
import {
  type Thread,
  Threads,
  retirementKey,
} from "../src/application/Threads.ts";

/** A row: a key's thread, and when it was opened. */
export interface Row extends Thread {
  readonly openedAt: DateTime.Utc;
}

export type Method = keyof Threads["Service"];

const sameMessage = (a: Thread, b: Thread) =>
  a.ref.channel === b.ref.channel && a.ref.ts === b.ref.ts;

export const make = Effect.gen(function* () {
  const rows = yield* Ref.make(new Map<string, Row>());
  const failing = yield* Ref.make<ReadonlySet<Method>>(new Set());

  const guard =
    (method: Method) =>
    <A>(effect: Effect.Effect<A>): Effect.Effect<A, PersistenceError> =>
      Effect.flatMap(Ref.get(failing), (methods) =>
        methods.has(method)
          ? Effect.fail(
              new PersistenceError({
                operation: `Threads.${method}`,
                cause: "the database is down",
              }),
            )
          : effect,
      );

  const service = Threads.of({
    find: (key) =>
      Effect.map(Ref.get(rows), (all) =>
        Option.fromNullishOr(all.get(key)),
      ).pipe(guard("find")),
    findMany: (keys) =>
      Effect.map(Ref.get(rows), (all) => {
        const found = new Map<string, Thread>();
        for (const key of keys) {
          const row = all.get(key);
          if (row !== undefined) found.set(key, row);
        }
        return found;
      }).pipe(guard("findMany")),
    open: ({ keys, ref, message, notes, at }) =>
      Ref.update(rows, (all) => {
        const next = new Map(all);
        const row = { ref, message, notes, openedAt: at };
        for (const key of keys) {
          const before = next.get(key);
          if (before === undefined || !sameMessage(before, row)) {
            next.set(key, row);
          }
        }
        return next;
      }).pipe(guard("open")),
    note: (ref, line) =>
      Ref.modify(rows, (all) => {
        const next = new Map(all);
        let after: Option.Option<ReadonlyArray<string>> = Option.none();
        for (const [key, row] of all) {
          if (row.ref.channel === ref.channel && row.ref.ts === ref.ts) {
            const notes = [...row.notes, line];
            next.set(key, { ...row, notes });
            after = Option.some(notes);
          }
        }
        return [after, next] as const;
      }).pipe(guard("note")),
    retire: (stagedKey) =>
      Ref.update(rows, (all) => {
        const next = new Map(all);
        const row = next.get(stagedKey);
        if (row !== undefined) {
          next.delete(stagedKey);
          next.set(retirementKey(row.ref), row);
        }
        return next;
      }).pipe(guard("retire")),
    completeRetirement: (ref) =>
      Ref.update(rows, (all) => {
        const next = new Map(all);
        for (const [key, row] of all) {
          if (
            row.ref.channel === ref.channel &&
            row.ref.ts === ref.ts &&
            ["deploy:", "retire:", "stage-deploy:"].some((prefix) =>
              key.startsWith(prefix),
            )
          )
            next.delete(key);
        }
        return next;
      }).pipe(guard("completeRetirement")),
    retiring: Ref.get(rows).pipe(
      Effect.map((all) =>
        [...all]
          .filter(([key]) => key.startsWith("retire:"))
          .map(([, row]) => row),
      ),
      guard("retiring"),
    ),
    forget: (keys, ref) =>
      Ref.update(rows, (all) => {
        const next = new Map(all);
        for (const key of keys) {
          const row = next.get(key);
          if (
            ref === undefined ||
            (row?.ref.channel === ref.channel && row.ref.ts === ref.ts)
          )
            next.delete(key);
        }
        return next;
      }).pipe(guard("forget")),
    forgetOpenedBefore: (at) =>
      Ref.update(rows, (all) => {
        const next = new Map(all);
        for (const [key, row] of all) {
          if (
            !key.startsWith("retire:") &&
            DateTime.toEpochMillis(row.openedAt) < DateTime.toEpochMillis(at)
          )
            next.delete(key);
        }
        return next;
      }).pipe(guard("forgetOpenedBefore")),
  });

  return {
    service,
    layer: Layer.succeed(Threads, service),
    rows,
    failing,
  };
});
