/**
 * Invitations, run for real against SQLite in memory with Better Auth's
 * tables beside ours. The reads are the adapter's own; the writes are the
 * sign-in system's, so a stand-in here does what its organization plugin
 * does (one pending invitation per address and workspace, a new lifetime
 * when sent again, the member made on accepting), as the person the test
 * says is asking.
 *
 * Who may invite and give what; that only the confirmed account with the
 * address sees an invitation, and anyone else is told it is not there; how
 * inviting again replaces; accepting, declining, revoking and expiring;
 * three invitation mails an hour to an address, counted apart from codes;
 * a limit per client; who may sign up while invited; and the operator's
 * mail to an address they let sign up, in the log.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Access } from "@durablehooks/tenancy/application/Access";
import { AccountMails } from "@durablehooks/tenancy/application/AccountMails";
import { ClientLimits } from "@durablehooks/tenancy/application/ClientLimits";
import { InvitationMails } from "@durablehooks/tenancy/application/InvitationMails";
import { InvitationRepository } from "@durablehooks/tenancy/application/InvitationRepository";
import { Invitations } from "@durablehooks/tenancy/application/Invitations";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import { SignInPolicy } from "@durablehooks/tenancy/application/SignInPolicy";
import { SignUpAllowlist } from "@durablehooks/tenancy/application/SignUpAllowlist";
import {
  SignUpInvitation,
  VerificationCode,
  WorkspaceInvitation,
} from "@durablehooks/tenancy/domain/AccountMail";
import type { EmailAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import type { InvitationId } from "@durablehooks/tenancy/domain/Invitation";
import { SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { sql } from "drizzle-orm";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import * as ClientLimitsD1 from "../src/ClientLimitsD1.ts";
import * as CodeMailRepositoryD1 from "../src/CodeMailRepositoryD1.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as EnvironmentRepositoryD1 from "../src/EnvironmentRepositoryD1.ts";
import * as InvitationRepositoryD1 from "../src/InvitationRepositoryD1.ts";
import * as WorkspaceRepositoryD1 from "../src/WorkspaceRepositoryD1.ts";
import {
  controlPlaneLayer,
  controlPlaneLayerWith,
  dashboard,
  invitationMailLayer,
  operator,
  operatorsList,
  Outbox,
  signInSystem,
  TestDatabaseWithSignIn,
} from "./support.ts";

const start = Date.UTC(2026, 11, 1, 12, 0, 0);
const day = 86_400_000;

const acme = WorkspaceId.make("org_acme");
const people = {
  mara: { id: "user_mara", email: "mara@example.com", name: "Mara" },
  tomas: { id: "user_tomas", email: "tomas@example.com", name: "Tomas" },
  ines: { id: "user_ines", email: "ines@example.com", name: "Ines" },
  ola: { id: "user_ola", email: "ola@example.com", name: "Ola" },
} as const;
type Who = keyof typeof people;

/** A user's identifier: one of `people` by name, or as given. */
const idOf = (who: string): string =>
  who in people ? people[who as Who].id : who;
/** An address as an inviter types it. */
const address = (email: string): EmailAddress => email;

/** Who the stand-in sign-in system takes the request to come from. */
class Acting extends Context.Service<Acting, Ref.Ref<string>>()("test/Acting") {
  static readonly layer = Layer.effect(Acting, Ref.make("nobody"));
}

/**
 * Something another request does while a use case is between its read and
 * its first write: run once, as the stand-in sign-in system is first asked
 * to write.
 */
class Meanwhile extends Context.Service<
  Meanwhile,
  Ref.Ref<Effect.Effect<void, unknown, ControlDatabase> | null>
>()("test/Meanwhile") {
  static readonly layer = Layer.effect(
    Meanwhile,
    Ref.make<Effect.Effect<void, unknown, ControlDatabase> | null>(null),
  );
}

/** A date as Better Auth writes one on SQLite. */
const iso = (at: DateTime.Utc) => DateTime.formatIso(at);

/**
 * The sign-in system's side of invitations, as its organization plugin
 * does them, on the test's database, as whoever `Acting` names.
 */
const SignInStandIn = Layer.unwrap(
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    const acting = yield* Acting;
    const meanwhile = yield* Meanwhile;
    const made = yield* Ref.make(0);
    const first = Effect.gen(function* () {
      const happen = yield* Ref.getAndSet(meanwhile, null);
      if (happen !== null) {
        yield* happen.pipe(Effect.provideService(ControlDatabase, db));
      }
    });
    const rows = (statement: ReturnType<typeof sql>) =>
      db.all<{ id: string; role: string; organizationId: string }>(statement);
    const signIn: InvitationRepositoryD1.SignInInvitations = {
      // As the organization plugin does with nothing replaced for it
      // (`cancelPendingInvitationsOnReInvite` off): no invitation is made
      // while one is pending for the address.
      invite: ({ organizationId, email, role }) =>
        Effect.gen(function* () {
          yield* first;
          const now = yield* DateTime.now;
          const expiresAt = iso(DateTime.addDuration(now, Duration.days(7)));
          const pending = yield* rows(
            sql`select "id" from "invitation" where "organizationId" = ${organizationId} and "email" = ${email} and "status" = 'pending' and "expiresAt" > ${iso(now)}`,
          );
          const existing = pending[0];
          // The sign-in system's own check of an address, stricter than
          // ours: two dots in a row are one it refuses.
          if (email.includes("..")) {
            return yield* new InvitationRepositoryD1.AddressRefused();
          }
          if (existing !== undefined) {
            return yield* new InvitationRepositoryD1.AlreadyInvited();
          }
          const id = `inv${yield* Ref.updateAndGet(made, (n) => n + 1)}`;
          yield* db.run(
            sql`insert into "invitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId") values (${id}, ${organizationId}, ${email}, ${role}, 'pending', ${expiresAt}, ${iso(now)}, ${yield* Ref.get(acting)})`,
          );
          return { id };
        }),
      cancel: (id) =>
        Effect.gen(function* () {
          yield* first;
          yield* db.run(
            sql`update "invitation" set "status" = 'canceled' where "id" = ${id}`,
          );
        }),
      accept: (id) =>
        Effect.gen(function* () {
          const [row] = yield* rows(
            sql`select "id", "role", "organizationId" from "invitation" where "id" = ${id}`,
          );
          yield* db.run(
            sql`update "invitation" set "status" = 'accepted' where "id" = ${id}`,
          );
          if (row !== undefined) {
            yield* signInSystem
              .member({
                organizationId: row.organizationId,
                userId: yield* Ref.get(acting),
                role: row.role,
                at: DateTime.toEpochMillis(yield* DateTime.now),
              })
              .pipe(Effect.provideService(ControlDatabase, db));
          }
        }),
      reject: (id) =>
        db.run(
          sql`update "invitation" set "status" = 'rejected' where "id" = ${id}`,
        ),
    };
    // Sending again writes the row itself, never through the sign-in
    // system, so what happens meanwhile happens just before that write.
    return Layer.effect(
      InvitationRepository,
      Effect.gen(function* () {
        const inner = yield* InvitationRepository;
        return InvitationRepository.of({
          ...inner,
          sendAgain: (input) =>
            Effect.andThen(Effect.orDie(first), inner.sendAgain(input)),
        });
      }),
    ).pipe(Layer.provide(InvitationRepositoryD1.layer(signIn)));
  }),
);

const TestLayer = Layer.mergeAll(
  Invitations.layer,
  AccountMails.layer.pipe(
    Layer.provide([CodeMailRepositoryD1.layer, Outbox.mailer]),
  ),
  ClientLimitsD1.layer,
).pipe(
  Layer.provideMerge(invitationMailLayer),
  Layer.provideMerge(Access.layer),
  Layer.provide(
    Layer.mergeAll(
      EnvironmentRepositoryD1.layer,
      WorkspaceRepositoryD1.layer({
        create: () => Effect.die("no workspace is made here"),
      }),
    ),
  ),
  Layer.provideMerge(SignInStandIn),
  Layer.provideMerge(Acting.layer),
  Layer.provideMerge(Meanwhile.layer),
  Layer.provideMerge(Outbox.layer),
  Layer.provideMerge(TestDatabaseWithSignIn),
  Layer.provide(SecureRandom.layerWebCrypto),
);

/** Acme, owned by Mara, with Tomas its admin and Ines a member; and Ola. */
const acmeWithPeople = Effect.gen(function* () {
  yield* TestClock.setTime(start);
  for (const person of Object.values(people)) {
    yield* signInSystem.user({ ...person, at: start, confirmed: true });
  }
  yield* signInSystem.organization({ id: acme, name: "Acme", at: start });
  for (const [who, role] of [
    ["mara", "owner"],
    ["tomas", "admin"],
    ["ines", "member"],
  ] as const) {
    yield* signInSystem.member({
      organizationId: acme,
      userId: people[who].id,
      role,
      at: start,
    });
  }
});

/** Runs a use case as `who`, the sign-in system taking it as theirs too. */
const as = <A, E, R>(
  who: string,
  run: (principal: SignedInUser) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    yield* Ref.set(yield* Acting, idOf(who));
    return yield* run(new SignedInUser({ userId: UserId.make(idOf(who)) }));
  });

const invite = (who: Who, email: string, role: "owner" | "admin" | "member") =>
  as(who, (caller) =>
    Effect.flatMap(Invitations, (use) =>
      use.invite(caller, acme, { email: address(email), role }),
    ),
  );

/** Someone invited who signs up: their account, confirmed or not. */
const signsUp = (id: string, email: string, confirmed = true) =>
  signInSystem.user({ id, email, at: start, confirmed });

const mailed = Effect.gen(function* () {
  return yield* Ref.get((yield* Outbox).sent);
});

describe("Invitations", () => {
  it.effect(
    "a member who may invite invites an address, and it is mailed one link to the dashboard",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;

        const sent = yield* invite("mara", "Nia@Example.com", "admin");
        const listed = yield* as("tomas", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );
        const [mail, ...more] = yield* mailed;

        expect(sent.mail).toBe("sent");
        expect(sent.invitation.email).toBe("nia@example.com");
        expect(sent.invitation.role).toBe("admin");
        expect(sent.invitation.invitedBy).toEqual({
          userId: UserId.make(people.mara.id),
          name: "Mara",
          email: people.mara.email,
        });
        expect(DateTime.toEpochMillis(sent.invitation.expiresAt) - start).toBe(
          7 * day,
        );
        expect(listed.map((invitation) => invitation.id)).toEqual([
          sent.invitation.id,
        ]);
        expect(more).toEqual([]);
        expect(mail).toEqual(
          new WorkspaceInvitation({
            to: "nia@example.com",
            workspace: "Acme",
            inviter: { name: "Mara", email: people.mara.email },
            role: "admin",
            link: `${dashboard}/app/invitations/${sent.invitation.id}?email=nia%40example.com`,
          }),
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a member may not invite, and nobody gives a role above their own",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;

        const byMember = yield* Effect.flip(
          invite("ines", "nia@example.com", "member"),
        );
        const ownerByAdmin = yield* Effect.flip(
          invite("tomas", "nia@example.com", "owner"),
        );
        const byOutsider = yield* Effect.flip(
          invite("ola", "nia@example.com", "member"),
        );
        const adminByAdmin = yield* invite("tomas", "nia@example.com", "admin");
        const pendingForMember = yield* Effect.flip(
          as("ines", (caller) =>
            Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
          ),
        );

        expect(byMember._tag).toBe("Forbidden");
        expect(byMember.message).toContain("does not let you invite");
        expect(ownerByAdmin._tag).toBe("Forbidden");
        expect(ownerByAdmin.message).toContain("above your own");
        expect(byOutsider._tag).toBe("Forbidden");
        expect(byOutsider.message).toBe(
          "You do not have access to this workspace.",
        );
        expect(adminByAdmin.invitation.role).toBe("admin");
        expect(pendingForMember._tag).toBe("Forbidden");
        // Nothing refused was mailed.
        expect((yield* mailed).length).toBe(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "an admin does not see, invite over, send again or revoke an invitation that makes an owner",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const owner = yield* invite("mara", "nia@example.com", "owner");
        const mailedBefore = (yield* mailed).length;
        // Inviting the address as a member would cancel the owner's
        // invitation: refused before anything is written or mailed.
        const over = yield* Effect.flip(
          invite("tomas", "Nia@Example.com", "member"),
        );

        const seen = yield* as("tomas", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );
        const again = yield* Effect.flip(
          as("tomas", (caller) =>
            Effect.flatMap(Invitations, (use) =>
              use.sendAgain(caller, acme, owner.invitation.id),
            ),
          ),
        );
        const revoked = yield* Effect.flip(
          as("tomas", (caller) =>
            Effect.flatMap(Invitations, (use) =>
              use.revoke(caller, acme, owner.invitation.id),
            ),
          ),
        );

        const standing = yield* as("mara", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );

        expect(over._tag).toBe("Forbidden");
        expect(over.message).toContain("pending invitation with a role above");
        expect(seen).toEqual([]);
        expect(again._tag).toBe("InvitationNotFound");
        expect(revoked._tag).toBe("InvitationNotFound");
        // The owner's invitation is as it was, and nothing more was mailed.
        expect(standing).toEqual([owner.invitation]);
        expect((yield* mailed).length).toBe(mailedBefore);
        // The owner, who may give it, may still invite over it.
        const replaced = yield* invite("mara", "nia@example.com", "member");
        expect(replaced.invitation.role).toBe("member");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "an invitation made between the read and the write is neither revoked nor replaced",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const member = yield* invite("mara", "nia@example.com", "member");
        // While Tomas invites the address as an admin, which would replace
        // the member's invitation he read, Mara replaces it with an owner's.
        yield* Ref.set(
          yield* Meanwhile,
          Effect.gen(function* () {
            const db = yield* ControlDatabase;
            const now = iso(yield* DateTime.now);
            const later = iso(
              DateTime.addDuration(yield* DateTime.now, Duration.days(7)),
            );
            yield* db.run(
              sql`update "invitation" set "status" = 'canceled' where "id" = ${member.invitation.id}`,
            );
            yield* db.run(
              sql`insert into "invitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId") values ('inv_owner', ${acme}, 'nia@example.com', 'owner', 'pending', ${later}, ${now}, ${people.mara.id})`,
            );
          }),
        );
        const mailedBefore = (yield* mailed).length;
        const raced = yield* Effect.flip(
          invite("tomas", "nia@example.com", "admin"),
        );
        const standing = yield* as("mara", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );

        expect(raced._tag).toBe("InvitedMeanwhile");
        // Nothing said of the invitation that stood in the way.
        expect(raced.message).not.toContain("owner");
        expect(
          standing.map(({ id, role }) => ({ id: String(id), role })),
        ).toEqual([{ id: "inv_owner", role: "owner" }]);
        expect((yield* mailed).length).toBe(mailedBefore);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "sending again extends only the invitation checked: one replaced or revoked meanwhile is not extended, another is untouched, nothing is mailed",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const first = yield* invite("mara", "nia@example.com", "member");
        const row = (id: string) =>
          Effect.gen(function* () {
            const db = yield* ControlDatabase;
            return yield* db.all<{ status: string; expiresAt: string }>(
              sql`select "status", "expiresAt" from "invitation" where "id" = ${id}`,
            );
          });
        yield* TestClock.adjust("1 day");
        yield* Ref.set(
          yield* Meanwhile,
          Effect.gen(function* () {
            const db = yield* ControlDatabase;
            const now = iso(yield* DateTime.now);
            const later = iso(
              DateTime.addDuration(yield* DateTime.now, Duration.days(7)),
            );
            yield* db.run(
              sql`update "invitation" set "status" = 'canceled' where "id" = ${first.invitation.id}`,
            );
            yield* db.run(
              sql`insert into "invitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId") values ('inv_other', ${acme}, 'nia@example.com', 'member', 'pending', ${later}, ${now}, ${people.mara.id})`,
            );
          }),
        );
        const mailedBefore = (yield* mailed).length;
        const again = yield* Effect.flip(
          as("tomas", (caller) =>
            Effect.flatMap(Invitations, (use) =>
              use.sendAgain(caller, acme, first.invitation.id),
            ),
          ),
        );

        expect(again._tag).toBe("InvitationNotFound");
        expect((yield* mailed).length).toBe(mailedBefore);
        // The one checked stays revoked, with its old expiry; the other
        // pending one is as it was made.
        expect(yield* row(first.invitation.id)).toEqual([
          {
            status: "canceled",
            expiresAt: iso(first.invitation.expiresAt),
          },
        ]);
        expect((yield* row("inv_other"))[0]?.expiresAt).toBe(
          iso(
            DateTime.addDuration(
              DateTime.makeUnsafe(start + day),
              Duration.days(7),
            ),
          ),
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("sending again gives the invitation checked 7 days from now", () =>
    Effect.gen(function* () {
      yield* acmeWithPeople;
      const first = yield* invite("mara", "nia@example.com", "member");
      yield* TestClock.adjust("2 days");
      const again = yield* as("mara", (caller) =>
        Effect.flatMap(Invitations, (use) =>
          use.sendAgain(caller, acme, first.invitation.id),
        ),
      );
      expect(again.invitation.id).toBe(first.invitation.id);
      expect(DateTime.toEpochMillis(again.invitation.expiresAt) - start).toBe(
        9 * day,
      );
      expect(again.mail).toBe("sent");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "an address the sign-in system will not take is refused as one to correct, with nothing made or mailed",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const mailedBefore = (yield* mailed).length;
        const refused = yield* Effect.flip(
          invite("mara", "nia@example..com", "member"),
        );
        const listed = yield* as("mara", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );

        expect(refused._tag).toBe("AddressNotInvitable");
        expect(refused).toMatchObject({ field: "email" });
        expect(listed).toEqual([]);
        expect((yield* mailed).length).toBe(mailedBefore);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "inviting again replaces the pending invitation; inviting a member is refused",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;

        const first = yield* invite("mara", "nia@example.com", "member");
        yield* TestClock.adjust("1 minute");
        const second = yield* invite("tomas", "nia@example.com", "admin");
        const listed = yield* as("mara", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );
        const member = yield* Effect.flip(
          invite("mara", "INES@example.com", "member"),
        );
        yield* signsUp("user_nia", "nia@example.com");
        const old = yield* as("user_nia", (caller) =>
          Effect.flatMap(Invitations, (use) =>
            use.read(caller, first.invitation.id),
          ),
        );

        expect(second.invitation.id).not.toBe(first.invitation.id);
        expect(listed.map(({ id, role }) => ({ id, role }))).toEqual([
          { id: second.invitation.id, role: "admin" },
        ]);
        expect(old.state).toBe("canceled");
        expect(member._tag).toBe("AlreadyMember");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "only the confirmed account with the address sees an invitation; to anyone else it is not there",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const sent = yield* invite("mara", "nia@example.com", "member");
        const id = sent.invitation.id;
        const unknown = "nothing-here" as InvitationId;
        const read = (who: string, which: InvitationId) =>
          Effect.flip(
            as(who, (caller) =>
              Effect.flatMap(Invitations, (use) => use.read(caller, which)),
            ),
          );

        const byOther = yield* read("ola", id);
        const byOtherUnknown = yield* read("ola", unknown);
        const byInviter = yield* read("mara", id);
        yield* signsUp("user_nia", "nia@example.com", false);
        const unconfirmed = yield* read("user_nia", id);
        const unconfirmedUnknown = yield* read("user_nia", unknown);
        yield* signInSystem.confirm("user_nia");
        const own = yield* as("user_nia", (caller) =>
          Effect.flatMap(Invitations, (use) => use.read(caller, id)),
        );

        for (const refused of [byOther, byOtherUnknown, byInviter]) {
          expect({ ...refused }).toEqual({ ...byOtherUnknown });
          expect(refused._tag).toBe("InvitationNotFound");
        }
        expect(unconfirmed._tag).toBe("AddressNotConfirmed");
        expect({ ...unconfirmedUnknown }).toEqual({ ...unconfirmed });
        expect(own.state).toBe("pending");
        expect(own.workspace).toEqual({ id: acme, name: "Acme" });
        expect(own.invitedBy).toEqual({
          name: "Mara",
          email: people.mara.email,
        });
        expect(own.role).toBe("member");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "accepting makes the person a member with the invited role, once",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const sent = yield* invite("tomas", "nia@example.com", "admin");
        yield* signsUp("user_nia", "nia@example.com");
        const nia = (
          f: (
            use: Invitations["Service"],
            caller: SignedInUser,
          ) => Effect.Effect<unknown, unknown>,
        ) =>
          as("user_nia", (caller) =>
            Effect.flatMap(Invitations, (use) => f(use, caller)),
          );

        const accepted = yield* as("user_nia", (caller) =>
          Effect.flatMap(Invitations, (use) =>
            use.accept(caller, sent.invitation.id),
          ),
        );
        const again = yield* Effect.flip(
          nia((use, caller) => use.accept(caller, sent.invitation.id)),
        );
        const declined = yield* Effect.flip(
          nia((use, caller) => use.decline(caller, sent.invitation.id)),
        );
        const listed = yield* as("mara", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );
        const role = yield* Effect.flatMap(Access, (access) =>
          access.toManageInvitations(
            new SignedInUser({ userId: UserId.make("user_nia") }),
            acme,
          ),
        );

        expect(accepted.workspace.id).toBe(acme);
        expect(accepted.role).toBe("admin");
        expect(again).toMatchObject({
          _tag: "InvitationNotPending",
          state: "accepted",
        });
        expect(declined).toMatchObject({
          _tag: "InvitationNotPending",
          state: "accepted",
        });
        expect(listed).toEqual([]);
        expect(role.role).toBe("admin");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("declining, revoking and seven days each end an invitation", () =>
    Effect.gen(function* () {
      yield* acmeWithPeople;
      const declined = yield* invite("mara", "nia@example.com", "member");
      const revoked = yield* invite("mara", "ken@example.com", "member");
      const expired = yield* invite("mara", "lu@example.com", "member");
      for (const [id, email] of [
        ["user_nia", "nia@example.com"],
        ["user_ken", "ken@example.com"],
        ["user_lu", "lu@example.com"],
      ] as const) {
        yield* signsUp(id, email);
      }

      yield* as("user_nia", (caller) =>
        Effect.flatMap(Invitations, (use) =>
          use.decline(caller, declined.invitation.id),
        ),
      );
      yield* as("tomas", (caller) =>
        Effect.flatMap(Invitations, (use) =>
          use.revoke(caller, acme, revoked.invitation.id),
        ),
      );
      const revokedAgain = yield* Effect.flip(
        as("tomas", (caller) =>
          Effect.flatMap(Invitations, (use) =>
            use.revoke(caller, acme, revoked.invitation.id),
          ),
        ),
      );
      yield* TestClock.adjust(Duration.days(7));
      const states = yield* Effect.forEach(
        [
          ["user_nia", declined],
          ["user_ken", revoked],
          ["user_lu", expired],
        ] as const,
        ([who, sent]) =>
          as(who, (caller) =>
            Effect.flatMap(Invitations, (use) =>
              use.read(caller, sent.invitation.id),
            ),
          ).pipe(Effect.map((invitation) => invitation.state)),
      );
      const late = yield* Effect.flip(
        as("user_lu", (caller) =>
          Effect.flatMap(Invitations, (use) =>
            use.accept(caller, expired.invitation.id),
          ),
        ),
      );
      const listed = yield* as("mara", (caller) =>
        Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
      );

      expect(revokedAgain._tag).toBe("InvitationNotFound");
      expect(states).toEqual(["rejected", "canceled", "expired"]);
      expect(late).toMatchObject({
        _tag: "InvitationNotPending",
        state: "expired",
      });
      expect(listed).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "sending again mails the same invitation and gives it seven days from then",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const sent = yield* invite("mara", "nia@example.com", "member");
        yield* TestClock.adjust(Duration.days(3));

        const again = yield* as("tomas", (caller) =>
          Effect.flatMap(Invitations, (use) =>
            use.sendAgain(caller, acme, sent.invitation.id),
          ),
        );
        const mails = yield* mailed;

        expect(again.invitation.id).toBe(sent.invitation.id);
        expect(again.mail).toBe("sent");
        expect(DateTime.toEpochMillis(again.invitation.expiresAt) - start).toBe(
          10 * day,
        );
        expect(mails.length).toBe(2);
        expect(mails[1]).toEqual(mails[0]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "an address is mailed three invitations an hour, from anyone; a fourth changes nothing",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        yield* signInSystem.organization({
          id: "org_globex",
          name: "Globex",
          at: start,
        });
        yield* signInSystem.member({
          organizationId: "org_globex",
          userId: people.ola.id,
          role: "owner",
          at: start,
        });

        yield* invite("mara", "nia@example.com", "member");
        yield* as("ola", (caller) =>
          Effect.flatMap(Invitations, (use) =>
            use.invite(caller, WorkspaceId.make("org_globex"), {
              email: address("nia@example.com"),
              role: "member",
            }),
          ),
        );
        const third = yield* invite("tomas", "nia@example.com", "admin");
        const fourth = yield* Effect.flip(
          invite("mara", "nia@example.com", "member"),
        );
        const sendAgain = yield* Effect.flip(
          as("mara", (caller) =>
            Effect.flatMap(Invitations, (use) =>
              use.sendAgain(caller, acme, third.invitation.id),
            ),
          ),
        );
        const listed = yield* as("mara", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );
        // Another address is not held back by this one's hour.
        const other = yield* invite("mara", "ken@example.com", "member");
        yield* TestClock.adjust("61 minutes");
        const nextHour = yield* invite("mara", "nia@example.com", "member");

        expect(fourth._tag).toBe("InvitedRecently");
        expect(fourth.message).toBe(
          "This address was already invited a moment ago. Try again in an hour.",
        );
        expect(sendAgain._tag).toBe("InvitedRecently");
        expect(listed.map(({ id, role }) => ({ id, role }))).toEqual([
          { id: third.invitation.id, role: "admin" },
        ]);
        expect(other.mail).toBe("sent");
        expect(nextHour.mail).toBe("sent");
        expect(
          (yield* mailed).filter((mail) => mail.to === "nia@example.com"),
        ).toHaveLength(4);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a mail that could not be sent leaves the invitation, and its place in the hour",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const { refusing } = yield* Outbox;

        yield* Ref.set(refusing, true);
        const unsent = yield* invite("mara", "nia@example.com", "member");
        yield* Ref.set(refusing, false);
        const listed = yield* as("mara", (caller) =>
          Effect.flatMap(Invitations, (use) => use.pending(caller, acme)),
        );
        const tries = [];
        for (let i = 0; i < 3; i++) {
          tries.push(
            (yield* as("mara", (caller) =>
              Effect.flatMap(Invitations, (use) =>
                use.sendAgain(caller, acme, unsent.invitation.id),
              ),
            )).mail,
          );
        }

        expect(unsent.mail).toBe("failed");
        expect(listed.map(({ id }) => id)).toEqual([unsent.invitation.id]);
        expect(tries).toEqual(["sent", "sent", "sent"]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "invitations never hold back a code: the two are counted apart",
    () =>
      Effect.gen(function* () {
        yield* acmeWithPeople;
        const mails = yield* InvitationMails;
        for (let i = 0; i < 3; i++) {
          const reservation = yield* mails.reserve("nia@example.com");
          yield* reservation.send(
            new SignUpInvitation({
              to: "nia@example.com",
              link: `${dashboard}/app/sign-up`,
            }),
          );
        }

        const held = yield* Effect.flip(mails.reserve("nia@example.com"));
        const code = yield* Effect.flatMap(AccountMails, (codes) =>
          codes.send(
            new VerificationCode({
              to: "nia@example.com",
              code: Redacted.make("042917"),
            }),
          ),
        );

        expect(held._tag).toBe("InvitedRecently");
        expect(code).toBe("sent");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a client is limited per window, and only that client", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const limits = yield* ClientLimits;
      const take = (key: string) =>
        Effect.flatMap(DateTime.now, (now) =>
          limits.take(key, now, { window: Duration.minutes(1), max: 3 }),
        );

      const first = [];
      for (let i = 0; i < 4; i++) {
        first.push(yield* take("invite:203.0.113.7"));
      }
      const elsewhere = yield* take("invite:198.51.100.4");
      yield* TestClock.adjust("61 seconds");
      const later = yield* take("invite:203.0.113.7");

      expect(first).toEqual([true, true, true, false]);
      expect(elsewhere).toBe(true);
      expect(later).toBe(true);
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Signing up while invited", () => {
  it.effect(
    "an address with a pending invitation may sign up, and not once it is answered, revoked or past its time",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* signInSystem.user({
          id: "user_mara",
          email: "mara@example.com",
          at: start,
        });
        yield* signInSystem.organization({
          id: "org_acme",
          name: "Acme",
          at: start,
        });
        const invitation = (
          id: string,
          email: string,
          status: string,
          expiresAt: number,
        ) =>
          signInSystem.invitation({
            id,
            organizationId: "org_acme",
            email,
            role: "member",
            inviterId: "user_mara",
            at: start,
            expiresAt,
            status,
          });
        yield* invitation(
          "a",
          "pending@example.com",
          "pending",
          start + 7 * day,
        );
        yield* invitation("b", "expired@example.com", "pending", start - 1);
        yield* invitation(
          "c",
          "revoked@example.com",
          "canceled",
          start + 7 * day,
        );
        yield* invitation(
          "d",
          "accepted@example.com",
          "accepted",
          start + 7 * day,
        );
        const policy = yield* SignInPolicy;

        const answers = yield* Effect.forEach(
          [
            "Pending@Example.com",
            "expired@example.com",
            "revoked@example.com",
            "accepted@example.com",
            "nobody@example.com",
          ],
          policy.mayCreateAccount,
        );
        yield* TestClock.adjust(Duration.days(7));
        const later = yield* policy.mayCreateAccount("pending@example.com");

        expect(answers).toEqual([true, false, false, false, false]);
        expect(later).toBe(false);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});

/** The control plane on a deployment that sends mail. */
const withMail = controlPlaneLayerWith(
  OperatorList.fixed(operatorsList),
  invitationMailLayer,
).pipe(Layer.provideMerge(Outbox.layer));

const LogEntry = Schema.Struct({
  action: Schema.String,
  outcome: Schema.String,
});

/** The log's actions on one address, oldest first. */
const loggedFor = (email: string) =>
  Effect.gen(function* () {
    const log = yield* OperatorLog;
    const page = yield* log.list({
      limit: 100,
      target: { kind: "sign-up-address", id: email },
    });
    return page.items
      .map(({ action, outcome }) =>
        Schema.decodeSync(LogEntry)({ action, outcome }),
      )
      .reverse();
  });

describe("An operator's word that an address may sign up", () => {
  it.effect(
    "letting an address sign up mails it the dashboard's sign-up, once, in the log",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const allowlist = yield* SignUpAllowlist;

        const allowed = yield* allowlist.allow(operator, {
          email: address("Nia@Example.com"),
        });
        const twice = yield* allowlist.allow(operator, {
          email: address("nia@example.com"),
        });
        const mails = yield* mailed;

        expect(allowed.email).toBe("nia@example.com");
        expect(allowed.mail).toBe("sent");
        expect(twice.mail).toBeNull();
        expect(mails).toEqual([
          new SignUpInvitation({
            to: "nia@example.com",
            link: `${dashboard}/app/sign-up?email=nia%40example.com`,
          }),
        ]);
        expect(yield* loggedFor("nia@example.com")).toEqual([
          { action: "sign-up.allow", outcome: "succeeded" },
          { action: "sign-up.invite", outcome: "succeeded" },
          { action: "sign-up.allow", outcome: "succeeded" },
        ]);
      }).pipe(Effect.provide(withMail)),
  );

  it.effect(
    "a mail that could not be sent still lets the address in, and the log says so",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const allowlist = yield* SignUpAllowlist;
        yield* Ref.set((yield* Outbox).refusing, true);

        const allowed = yield* allowlist.allow(operator, {
          email: address("nia@example.com"),
        });
        const policy = yield* SignInPolicy;

        expect(allowed.mail).toBe("failed");
        expect(yield* policy.mayCreateAccount("nia@example.com")).toBe(true);
        expect(yield* loggedFor("nia@example.com")).toEqual([
          { action: "sign-up.allow", outcome: "succeeded" },
          { action: "sign-up.invite", outcome: "failed" },
        ]);
      }).pipe(Effect.provide(withMail)),
  );

  it.effect(
    "an operator can send the mail again, within the hour's three, and each time is logged",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const allowlist = yield* SignUpAllowlist;
        const again = (email: string) =>
          allowlist.inviteAgain(operator, { email: address(email) });

        yield* allowlist.allow(operator, { email: address("nia@example.com") });
        yield* again("nia@example.com");
        yield* again("nia@example.com");
        const held = yield* Effect.flip(again("nia@example.com"));
        const configured = yield* again("listed@example.test");
        const unknown = yield* Effect.flip(again("nobody@example.com"));

        expect(held._tag).toBe("InvitedRecently");
        expect(configured).toBeUndefined();
        expect(unknown._tag).toBe("AllowedAddressNotFound");
        expect(yield* loggedFor("nia@example.com")).toEqual([
          { action: "sign-up.allow", outcome: "succeeded" },
          { action: "sign-up.invite", outcome: "succeeded" },
          { action: "sign-up.invite-again", outcome: "succeeded" },
          { action: "sign-up.invite-again", outcome: "succeeded" },
          { action: "sign-up.invite-again", outcome: "failed" },
        ]);
        expect(yield* loggedFor("nobody@example.com")).toEqual([]);
      }).pipe(Effect.provide(withMail)),
  );

  it.effect(
    "with no mail, nothing is sent and sending again is not there",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const allowlist = yield* SignUpAllowlist;

        const allowed = yield* allowlist.allow(operator, {
          email: address("nia@example.com"),
        });
        const again = yield* Effect.flip(
          allowlist.inviteAgain(operator, {
            email: address("nia@example.com"),
          }),
        );

        expect(allowed.mail).toBeNull();
        expect(again._tag).toBe("MailOff");
        expect(yield* loggedFor("nia@example.com")).toEqual([
          { action: "sign-up.allow", outcome: "succeeded" },
        ]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});
