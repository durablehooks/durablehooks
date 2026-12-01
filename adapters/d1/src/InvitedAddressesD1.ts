/**
 * `InvitedAddresses` on the sign-in system's `invitation` table: whether an
 * address has an invitation pending, to any workspace, not past its time.
 * One statement, asked by the sign-in system before it makes an account.
 * The address is compared in lower case, as the sign-in system writes it;
 * the time as ISO 8601 text, as it writes that.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { InvitedAddresses } from "@durablehooks/tenancy/application/InvitedAddresses";
import { and, eq, gt, sql } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";
import { invitation } from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";

export const layer = Layer.effect(
  InvitedAddresses,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const isInvited = Effect.fn("InvitedAddresses.isInvited")(function* (
      address: string,
      now: DateTime.Utc,
    ) {
      const rows = yield* db
        .select({ id: invitation.id })
        .from(invitation)
        .where(
          and(
            eq(sql`lower(${invitation.email})`, address.toLowerCase()),
            eq(invitation.status, "pending"),
            gt(invitation.expiresAt, DateTime.formatIso(now)),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }, failAs("InvitedAddresses.isInvited"));

    return InvitedAddresses.of({ isInvited });
  }),
);
