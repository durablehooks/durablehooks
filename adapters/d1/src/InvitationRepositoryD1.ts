/**
 * `InvitationRepository` on the sign-in system: an invitation is a Better
 * Auth organization plugin's. Its reads go straight to the sign-in
 * system's tables in the control database (`authTables.ts`), one
 * statement each. Its writes are the sign-in system's own endpoints, run
 * as the person whose request is being answered, which the Worker hosting
 * the sign-in system hands this as functions (`SignInInvitations`), as it
 * hands `WorkspaceRepositoryD1` its way of creating an organization: so
 * this adapter knows the control database and nothing of the sign-in
 * library, and an invitation is made, revoked, accepted and declined by
 * the library's own rules (one pending invitation per address, the member
 * made with the invitation's role in the same step).
 *
 * Replacing an invitation revokes, by identifier, exactly those the use
 * case checked, then asks for a new one. The sign-in system is configured
 * not to replace anything itself, and refuses to make an invitation while
 * one is pending for the address (`AlreadyInvited`), so one made since the
 * check stands, and this answers `InvitedMeanwhile`.
 *
 * Sending one again is the one write this makes itself, on the
 * invitation's row: the sign-in system resends only by address, which
 * could extend, or with nothing pending make, another invitation than the
 * one the use case checked, and it offers nothing by identifier. One
 * conditional statement gives the row its new expiry only while its
 * identifier, workspace, `pending` status and role are still those
 * checked. The sign-in system's resend writes that one column and nothing
 * else (no hook, and its mail is not configured: ours is sent), so for a
 * row that matches the two are the same. Nothing else about an invitation
 * is ever written here directly.
 *
 * Dates are ISO 8601 text, as Better Auth writes them on SQLite, so "not
 * past its time" is compared as text with the time now in the same form.
 * A stored role that names none of ours is read as `member`, the least.
 */
import {
  failAs,
  PersistenceError,
} from "@durablehooks/kernel/PersistenceError";
import { InvitationRepository } from "@durablehooks/tenancy/application/InvitationRepository";
import {
  InvitationId,
  PendingInvitation,
  StoredStatus,
} from "@durablehooks/tenancy/domain/Invitation";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import {
  highest,
  type WorkspaceRole,
} from "@durablehooks/tenancy/domain/WorkspaceRole";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { Data, DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  AddressNotInvitable,
  InvitedMeanwhile,
} from "@durablehooks/tenancy/application/InvitationRepository";
import {
  invitation,
  member,
  organization,
  StoredDate,
  user,
} from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";

/**
 * The sign-in system refused to make an invitation because one is already
 * pending for the address in the workspace.
 */
export class AlreadyInvited extends Data.TaggedError("AlreadyInvited") {}

/** The sign-in system refused the address as not one it takes. */
export class AddressRefused extends Data.TaggedError("AddressRefused") {}

const addressNotInvitable = new AddressNotInvitable({
  field: "email",
  message:
    "This is not an address an invitation can be sent to. Check it for a typo.",
});

const invitedMeanwhile = new InvitedMeanwhile({
  message:
    "This address was invited to the workspace while you were inviting it, so yours was not made. Look at the pending invitations, then try again.",
});

/**
 * What the sign-in system does with invitations, as the person whose
 * request is being answered. Each fails with whatever the sign-in system
 * threw, which is a store failure here: the use case has already decided
 * the person may.
 */
export interface SignInInvitations {
  /**
   * Invites `email` to the organization with `role`, failing with
   * `AlreadyInvited` while one is pending for it, and `AddressRefused` for
   * an address the sign-in system does not take. Answers the invitation's
   * identifier.
   */
  readonly invite: (input: {
    readonly organizationId: string;
    readonly email: string;
    readonly role: WorkspaceRole;
  }) => Effect.Effect<{ readonly id: string }, unknown>;
  readonly cancel: (invitationId: string) => Effect.Effect<unknown, unknown>;
  readonly accept: (invitationId: string) => Effect.Effect<unknown, unknown>;
  readonly reject: (invitationId: string) => Effect.Effect<unknown, unknown>;
}

const Row = Schema.Struct({
  id: InvitationId,
  workspaceId: WorkspaceId,
  workspaceName: Schema.String,
  email: Schema.String,
  role: Schema.NullOr(Schema.String),
  status: StoredStatus,
  createdAt: StoredDate,
  expiresAt: StoredDate,
  inviterId: UserId,
  inviterName: Schema.String,
  inviterEmail: Schema.String,
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));
const decodeId = Schema.decodeUnknownEffect(InvitationId);

const Account = Schema.Struct({
  email: Schema.String,
  emailVerified: Schema.Union([Schema.Number, Schema.Boolean]),
});
const decodeAccounts = Schema.decodeUnknownEffect(Schema.Array(Account));

/** A stored role as ours: the highest it names, or the least. */
const roleOf = (stored: string | null): WorkspaceRole =>
  Option.getOrElse(highest(stored ?? ""), () => "member" as const);

/** A time as Better Auth writes one on SQLite, to compare with its text. */
const asStored = (at: DateTime.Utc): string => DateTime.formatIso(at);

export const layer = (signIn: SignInInvitations) =>
  Layer.effect(
    InvitationRepository,
    Effect.gen(function* () {
      const db = yield* ControlDatabase;

      /** Invitations with their workspace's name and their inviter's. */
      const withNames = () =>
        db
          .select({
            id: invitation.id,
            workspaceId: invitation.organizationId,
            workspaceName: organization.name,
            email: invitation.email,
            role: invitation.role,
            status: invitation.status,
            createdAt: invitation.createdAt,
            expiresAt: invitation.expiresAt,
            inviterId: invitation.inviterId,
            inviterName: user.name,
            inviterEmail: user.email,
          })
          .from(invitation)
          .innerJoin(
            organization,
            eq(organization.id, invitation.organizationId),
          )
          .innerJoin(user, eq(user.id, invitation.inviterId));

      const stored = (row: typeof Row.Type) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        email: row.email.toLowerCase(),
        role: roleOf(row.role),
        status: row.status,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        invitedBy: {
          userId: row.inviterId,
          name: row.inviterName,
          email: row.inviterEmail,
        },
      });

      const find = Effect.fn("InvitationRepository.find")(function* (
        id: InvitationId,
      ) {
        const rows = yield* decodeRows(
          yield* withNames().where(eq(invitation.id, id)).limit(1),
        );
        return Option.map(Option.fromUndefinedOr(rows[0]), stored);
      }, failAs("InvitationRepository.find"));

      const pendingIn = Effect.fn("InvitationRepository.pendingIn")(function* (
        workspaceId: WorkspaceId,
        now: DateTime.Utc,
        limit: number,
      ) {
        const rows = yield* decodeRows(
          yield* withNames()
            .where(
              and(
                eq(invitation.organizationId, workspaceId),
                eq(invitation.status, "pending"),
                gt(invitation.expiresAt, asStored(now)),
              ),
            )
            .orderBy(desc(invitation.createdAt), desc(invitation.id))
            .limit(limit),
        );
        return rows.map((row) => new PendingInvitation(stored(row)));
      }, failAs("InvitationRepository.pendingIn"));

      const pendingFor = Effect.fn("InvitationRepository.pendingFor")(
        function* (workspaceId: WorkspaceId, email: string, now: DateTime.Utc) {
          const rows = yield* decodeRows(
            yield* withNames().where(
              and(
                eq(invitation.organizationId, workspaceId),
                eq(sql`lower(${invitation.email})`, email.toLowerCase()),
                eq(invitation.status, "pending"),
                gt(invitation.expiresAt, asStored(now)),
              ),
            ),
          );
          return rows.map((row) => new PendingInvitation(stored(row)));
        },
        failAs("InvitationRepository.pendingFor"),
      );

      const isMemberAddress = Effect.fn("InvitationRepository.isMemberAddress")(
        function* (workspaceId: WorkspaceId, email: string) {
          const rows = yield* db
            .select({ id: member.id })
            .from(member)
            .innerJoin(user, eq(user.id, member.userId))
            .where(
              and(
                eq(member.organizationId, workspaceId),
                eq(sql`lower(${user.email})`, email.toLowerCase()),
              ),
            )
            .limit(1);
          return rows.length > 0;
        },
        failAs("InvitationRepository.isMemberAddress"),
      );

      const recipient = Effect.fn("InvitationRepository.recipient")(function* (
        userId: UserId,
      ) {
        const rows = yield* decodeAccounts(
          yield* db
            .select({ email: user.email, emailVerified: user.emailVerified })
            .from(user)
            .where(eq(user.id, userId))
            .limit(1),
        );
        return Option.map(Option.fromUndefinedOr(rows[0]), (row) => ({
          email: row.email.toLowerCase(),
          confirmed: row.emailVerified === true || row.emailVerified === 1,
        }));
      }, failAs("InvitationRepository.recipient"));

      const invite = Effect.fn("InvitationRepository.invite")(
        function* (input: {
          readonly workspaceId: WorkspaceId;
          readonly email: string;
          readonly role: WorkspaceRole;
          readonly replacing: ReadonlyArray<InvitationId>;
        }) {
          for (const id of input.replacing) {
            yield* signIn
              .cancel(id)
              .pipe(failAs("InvitationRepository.invite"));
          }
          const made = yield* signIn
            .invite({
              organizationId: input.workspaceId,
              email: input.email,
              role: input.role,
            })
            .pipe(
              Effect.catchIf(
                (error): error is AlreadyInvited =>
                  error instanceof AlreadyInvited,
                () => Effect.fail(invitedMeanwhile),
              ),
              Effect.catchIf(
                (error): error is AddressRefused =>
                  error instanceof AddressRefused,
                () => Effect.fail(addressNotInvitable),
              ),
              Effect.mapError((error) =>
                error instanceof InvitedMeanwhile ||
                error instanceof AddressNotInvitable
                  ? error
                  : new PersistenceError({
                      operation: "InvitationRepository.invite",
                      cause: error,
                    }),
              ),
            );
          return yield* decodeId(made.id).pipe(
            failAs("InvitationRepository.invite"),
          );
        },
      );

      const sendAgain = Effect.fn("InvitationRepository.sendAgain")(
        function* (input: {
          readonly id: InvitationId;
          readonly workspaceId: WorkspaceId;
          readonly role: WorkspaceRole;
          readonly expiresAt: DateTime.Utc;
        }) {
          const written = yield* db
            .update(invitation)
            .set({ expiresAt: asStored(input.expiresAt) })
            .where(
              and(
                eq(invitation.id, input.id),
                eq(invitation.organizationId, input.workspaceId),
                eq(invitation.status, "pending"),
                eq(invitation.role, input.role),
              ),
            )
            .returning({ id: invitation.id });
          return written.length > 0;
        },
        failAs("InvitationRepository.sendAgain"),
      );

      const revoke = Effect.fn("InvitationRepository.revoke")(function* (
        id: InvitationId,
      ) {
        yield* signIn.cancel(id);
      }, failAs("InvitationRepository.revoke"));

      const accept = Effect.fn("InvitationRepository.accept")(function* (
        id: InvitationId,
      ) {
        yield* signIn.accept(id);
      }, failAs("InvitationRepository.accept"));

      const decline = Effect.fn("InvitationRepository.decline")(function* (
        id: InvitationId,
      ) {
        yield* signIn.reject(id);
      }, failAs("InvitationRepository.decline"));

      return InvitationRepository.of({
        find,
        pendingIn,
        pendingFor,
        isMemberAddress,
        recipient,
        invite,
        sendAgain,
        revoke,
        accept,
        decline,
      });
    }),
  );
