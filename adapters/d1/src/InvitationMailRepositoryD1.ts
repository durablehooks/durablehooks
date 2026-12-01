/**
 * `InvitationMailRepository` on the control database: how many invitations
 * each address was mailed in the hour being counted. The same statements as
 * `CodeMailRepositoryD1`, on a table of its own (`invitation_mails`), so
 * the two counts never meet: a claim is one insert that, for an address
 * already there, writes only if the hour's count is not full (an hour that
 * has ended starts again at one) and the last mail is at least as old as
 * `since`, and returns the row only if it wrote it. Repeated after a
 * transient failure that had applied (`RetryingD1`), it answers no: the
 * mail is held, never sent twice.
 *
 * A release takes the claim made at that moment back out of the row.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import type { CodeMailLimits } from "@durablehooks/tenancy/application/CodeMailRepository";
import { InvitationMailRepository } from "@durablehooks/tenancy/application/InvitationMailRepository";
import { and, eq, lt, lte, sql } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { invitationMails } from "./schema.ts";

export const layer = Layer.effect(
  InvitationMailRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const claim = Effect.fn("InvitationMailRepository.claim")(function* (
      address: string,
      at: DateTime.Utc,
      limits: CodeMailLimits,
    ) {
      const sentAt = DateTime.toEpochMillis(at);
      const hourSince = DateTime.toEpochMillis(limits.hourSince);
      // Each side of `set` reads the row as it was before this statement.
      const hourEnded = lte(invitationMails.hourStartedAt, hourSince);
      const written = yield* db
        .insert(invitationMails)
        .values({ address, sentAt, hourStartedAt: sentAt, hourCount: 1 })
        .onConflictDoUpdate({
          target: invitationMails.address,
          set: {
            sentAt,
            hourStartedAt: sql`case when ${hourEnded} then ${sentAt} else ${invitationMails.hourStartedAt} end`,
            hourCount: sql`case when ${hourEnded} then 1 else ${invitationMails.hourCount} + 1 end`,
          },
          setWhere: sql`${lte(invitationMails.sentAt, DateTime.toEpochMillis(limits.since))} and (${hourEnded} or ${lt(invitationMails.hourCount, limits.hourly)})`,
        })
        .returning({ address: invitationMails.address });
      return written.length > 0;
    }, failAs("InvitationMailRepository.claim"));

    const release = Effect.fn("InvitationMailRepository.release")(function* (
      address: string,
      at: DateTime.Utc,
    ) {
      yield* db
        .update(invitationMails)
        .set({ sentAt: 0, hourCount: sql`${invitationMails.hourCount} - 1` })
        .where(
          and(
            eq(invitationMails.address, address),
            eq(invitationMails.sentAt, DateTime.toEpochMillis(at)),
          ),
        );
    }, failAs("InvitationMailRepository.release"));

    return InvitationMailRepository.of({ claim, release });
  }),
);
