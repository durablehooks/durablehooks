/**
 * `CodeMailRepository` on the control database: when each address was last
 * sent a code, and how many it was sent in the hour being counted. One
 * statement per method.
 *
 * A claim is an insert that, for an address already there, writes only if
 * the last code is at least as old as `since` and the hour's count is not
 * full (an hour that has ended starts again at one), and returns the row
 * only if it wrote it. SQLite runs the statement whole, so two requests
 * claiming the same address at once get one yes between them, on whichever
 * isolate they run. Repeated after a transient failure that had applied
 * (`RetryingD1`), it answers no: the mail is held, never sent twice.
 *
 * A release leaves the row and takes the claim out of it: the time goes
 * back to the epoch, so the next ask is not held by the minute, and the
 * hour's count goes down by one.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import {
  type CodeMailLimits,
  CodeMailRepository,
} from "@durablehooks/tenancy/application/CodeMailRepository";
import { and, eq, lt, lte, sql } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { codeMails } from "./schema.ts";

export const layer = Layer.effect(
  CodeMailRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const claim = Effect.fn("CodeMailRepository.claim")(function* (
      address: string,
      at: DateTime.Utc,
      limits: CodeMailLimits,
    ) {
      const sentAt = DateTime.toEpochMillis(at);
      const hourSince = DateTime.toEpochMillis(limits.hourSince);
      // Each side of `set` reads the row as it was before this statement.
      const hourEnded = lte(codeMails.hourStartedAt, hourSince);
      const written = yield* db
        .insert(codeMails)
        .values({ address, sentAt, hourStartedAt: sentAt, hourCount: 1 })
        .onConflictDoUpdate({
          target: codeMails.address,
          set: {
            sentAt,
            hourStartedAt: sql`case when ${hourEnded} then ${sentAt} else ${codeMails.hourStartedAt} end`,
            hourCount: sql`case when ${hourEnded} then 1 else ${codeMails.hourCount} + 1 end`,
          },
          setWhere: sql`${lte(codeMails.sentAt, DateTime.toEpochMillis(limits.since))} and (${hourEnded} or ${lt(codeMails.hourCount, limits.hourly)})`,
        })
        .returning({ address: codeMails.address });
      return written.length > 0;
    }, failAs("CodeMailRepository.claim"));

    const release = Effect.fn("CodeMailRepository.release")(function* (
      address: string,
      at: DateTime.Utc,
    ) {
      yield* db
        .update(codeMails)
        .set({ sentAt: 0, hourCount: sql`${codeMails.hourCount} - 1` })
        .where(
          and(
            eq(codeMails.address, address),
            eq(codeMails.sentAt, DateTime.toEpochMillis(at)),
          ),
        );
    }, failAs("CodeMailRepository.release"));

    return CodeMailRepository.of({ claim, release });
  }),
);
