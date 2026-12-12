/**
 * What this package's tests run on: the tenancy use cases, on the real
 * repositories, on a fresh in-memory SQLite database with the committed
 * migrations applied. Only workspaces are a stand-in, because they belong to
 * the sign-in system: here they are a list in memory. The real reads of the
 * sign-in system's tables are tested on their own, in
 * `WorkspaceMembership.test.ts`, and the control plane's on
 * `TestDatabaseWithSignIn`. The store of an environment's webhook data is a
 * stand-in too, an object elsewhere: here it records what it was asked.
 */
import { Access } from "@durablehooks/tenancy/application/Access";
import { ApiKeys } from "@durablehooks/tenancy/application/ApiKeys";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import {
  EnvironmentStore,
  EnvironmentStoreGone,
  EnvironmentStoreUnavailable,
} from "@durablehooks/tenancy/application/EnvironmentStore";
import { Find } from "@durablehooks/tenancy/application/Find";
import { InvitationMails } from "@durablehooks/tenancy/application/InvitationMails";
import { Mailer, MailNotSent } from "@durablehooks/tenancy/application/Mailer";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import { OperatorLogRepository } from "@durablehooks/tenancy/application/OperatorLogRepository";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { Operators } from "@durablehooks/tenancy/application/Operators";
import { People } from "@durablehooks/tenancy/application/People";
import { SignInPolicy } from "@durablehooks/tenancy/application/SignInPolicy";
import { SignUpAllowlist } from "@durablehooks/tenancy/application/SignUpAllowlist";
import { SavedViews } from "@durablehooks/tenancy/application/SavedViews";
import { SecretsKeyRotation } from "@durablehooks/tenancy/application/SecretsKeyRotation";
import { TenantDirectory } from "@durablehooks/tenancy/application/TenantDirectory";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import type { AccountMail } from "@durablehooks/tenancy/domain/AccountMail";
import type {
  KeyInUse,
  NotAskedReason,
} from "@durablehooks/tenancy/domain/KeyRotation";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { SignupAllowlist } from "@durablehooks/tenancy/domain/SignupPolicy";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { type SQL, sql } from "drizzle-orm";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Context, DateTime, Effect, Layer, Option, Ref, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import * as ApiKeyRepositoryD1 from "../src/ApiKeyRepositoryD1.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as EnvironmentRepositoryD1 from "../src/EnvironmentRepositoryD1.ts";
import * as InvitationMailRepositoryD1 from "../src/InvitationMailRepositoryD1.ts";
import * as InvitedAddressesD1 from "../src/InvitedAddressesD1.ts";
import * as OperatorLogRepositoryD1 from "../src/OperatorLogRepositoryD1.ts";
import * as PeopleRepositoryD1 from "../src/PeopleRepositoryD1.ts";
import * as SavedViewRepositoryD1 from "../src/SavedViewRepositoryD1.ts";
import * as SignUpAllowlistRepositoryD1 from "../src/SignUpAllowlistRepositoryD1.ts";
import * as WorkspaceDirectoryRepositoryD1 from "../src/WorkspaceDirectoryRepositoryD1.ts";
import { relations } from "../src/schema.ts";

const migrationsFolder = new URL("../migrations", import.meta.url).pathname;

/**
 * Better Auth's tables that this package reads, as its migrate step creates
 * them on SQLite (copied from a local stack's database). They are never in
 * our migrations, so the tests make them here.
 */
export const authTables = [
  `create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null)`,
  `create table "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade, "activeOrganizationId" text)`,
  `create table "organization" ("id" text not null primary key, "name" text not null, "slug" text not null unique, "logo" text, "createdAt" date not null, "metadata" text)`,
  `create table "member" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "userId" text not null references "user" ("id") on delete cascade, "role" text not null, "createdAt" date not null)`,
  `create table "invitation" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "email" text not null, "role" text, "status" text not null, "expiresAt" date not null, "createdAt" date not null, "inviterId" text not null references "user" ("id") on delete cascade)`,
];

/** A fresh control database with our migrations applied, and nothing in it. */
export const TestDatabase = Layer.effect(
  ControlDatabase,
  Effect.gen(function* () {
    const db = yield* BunDrizzle.makeWithDefaults({ relations });
    yield* migrate(db, { migrationsFolder }).pipe(Effect.orDie);
    return db;
  }),
).pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:" })));

/**
 * The same database with Better Auth's tables made too, empty: what the
 * control plane's use cases read people, sessions and workspaces from.
 */
export const TestDatabaseWithSignIn = Layer.effectDiscard(
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    for (const statement of authTables) {
      yield* db.run(sql.raw(statement)).pipe(Effect.orDie);
    }
  }),
).pipe(Layer.provideMerge(TestDatabase));

/** Runs one statement against the test's database. */
const run = (statement: SQL) =>
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    yield* db.run(statement);
  }).pipe(Effect.orDie);

/** A date as Better Auth writes one on SQLite. */
const stored = (millis: number) => new Date(millis).toISOString();

/** The sign-in system's rows, as Better Auth would have written them. */
export const signInSystem = {
  user: (input: {
    readonly id: string;
    readonly email: string;
    readonly name?: string;
    readonly at: number;
    readonly confirmed?: boolean;
  }) =>
    run(
      sql`insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values (${input.id}, ${input.name ?? input.id}, ${input.email}, ${input.confirmed === true ? 1 : 0}, ${stored(input.at)}, ${stored(input.at)})`,
    ),
  /** Confirms an account's address, as entering its code does. */
  confirm: (userId: string) =>
    run(sql`update "user" set "emailVerified" = 1 where "id" = ${userId}`),
  invitation: (input: {
    readonly id: string;
    readonly organizationId: string;
    readonly email: string;
    readonly role: string;
    readonly inviterId: string;
    readonly at: number;
    readonly expiresAt: number;
    readonly status?: string;
  }) =>
    run(
      sql`insert into "invitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId") values (${input.id}, ${input.organizationId}, ${input.email}, ${input.role}, ${input.status ?? "pending"}, ${stored(input.expiresAt)}, ${stored(input.at)}, ${input.inviterId})`,
    ),
  session: (input: {
    readonly id: string;
    readonly userId: string;
    readonly at: number;
    readonly updatedAt?: number;
    readonly userAgent?: string;
  }) =>
    run(
      sql`insert into "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userAgent", "userId") values (${input.id}, ${stored(input.at + 30 * 86_400_000)}, ${`token-${input.id}`}, ${stored(input.at)}, ${stored(input.updatedAt ?? input.at)}, ${input.userAgent ?? ""}, ${input.userId})`,
    ),
  organization: (input: {
    readonly id: string;
    readonly name: string;
    readonly at: number;
  }) =>
    run(
      sql`insert into "organization" ("id", "name", "slug", "createdAt") values (${input.id}, ${input.name}, ${`slug-${input.id}`}, ${stored(input.at)})`,
    ),
  member: (input: {
    readonly organizationId: string;
    readonly userId: string;
    readonly role: string;
    readonly at: number;
  }) =>
    run(
      sql`insert into "member" ("id", "organizationId", "userId", "role", "createdAt") values (${`member-${input.organizationId}-${input.userId}`}, ${input.organizationId}, ${input.userId}, ${input.role}, ${stored(input.at)})`,
    ),
};

const WorkspacesInMemory = Layer.effect(
  WorkspaceRepository,
  Effect.gen(function* () {
    const all = yield* Ref.make<
      ReadonlyArray<{ readonly workspace: Workspace; readonly owner: UserId }>
    >([]);
    return WorkspaceRepository.of({
      create: ({ name, owner }) =>
        Ref.modify(all, (existing) => {
          const workspace = new Workspace({
            id: WorkspaceId.make(`ws_${existing.length + 1}`),
            name,
          });
          return [workspace, [...existing, { workspace, owner }]];
        }),
      listFor: (userId) =>
        Effect.map(Ref.get(all), (existing) =>
          existing
            .filter((entry) => entry.owner === userId)
            .map((entry) => entry.workspace),
        ),
      membersOf: (workspaceId, limit) =>
        Effect.map(Ref.get(all), (existing) =>
          existing
            .filter((entry) => entry.workspace.id === workspaceId)
            .slice(0, limit)
            .map(
              (entry) =>
                new Member({
                  userId: entry.owner,
                  name: entry.owner,
                  email: `${entry.owner}@example.test`,
                  role: "owner",
                  joinedAt: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
                }),
            ),
        ),
      isMember: (userId, workspaceId) =>
        Effect.map(Ref.get(all), (existing) =>
          existing.some(
            (entry) =>
              entry.owner === userId && entry.workspace.id === workspaceId,
          ),
        ),
      roleOf: (userId, workspaceId) =>
        Effect.map(Ref.get(all), (existing) =>
          existing.some(
            (entry) =>
              entry.owner === userId && entry.workspace.id === workspaceId,
          )
            ? Option.some("owner")
            : Option.none(),
        ),
    });
  }),
);

export const TestLayer = Layer.mergeAll(
  Workspaces.layer,
  Environments.layer,
  ApiKeys.layer,
  SavedViews.layer,
).pipe(
  Layer.provideMerge(Access.layer),
  Layer.provide(
    Layer.mergeAll(
      EnvironmentRepositoryD1.layer,
      ApiKeyRepositoryD1.layer,
      WorkspacesInMemory,
    ),
  ),
  // Saved views' own store, which their tests also write to directly.
  Layer.provideMerge(SavedViewRepositoryD1.layer),
  Layer.provideMerge(TestDatabase),
  Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
);

/**
 * The operator log on the real repository, on its own database. `repository`
 * may change what the real one does, to make a write fail.
 */
export const operatorLogLayer = (
  repository: (
    real: OperatorLogRepository["Service"],
  ) => OperatorLogRepository["Service"] = (real) => real,
) =>
  OperatorLog.layer.pipe(
    Layer.provide(
      Layer.effect(
        OperatorLogRepository,
        Effect.gen(function* () {
          return repository(yield* OperatorLogRepository);
        }),
      ).pipe(Layer.provide(OperatorLogRepositoryD1.layer)),
    ),
    Layer.provideMerge(TestDatabase),
    Layer.provide(SecureRandom.layerWebCrypto),
  );

export const mara = new SignedInUser({ userId: UserId.make("user_mara") });
export const tomas = new SignedInUser({ userId: UserId.make("user_tomas") });

/**
 * The operators' list, and the deployment's sign-up list, in these tests.
 * The founder is an operator on no sign-up list.
 */
export const operatorsList = "operator@example.test, Founder@example.test";
export const configuredAllowlist = Schema.decodeSync(SignupAllowlist)(
  "listed@example.test, operator@example.test",
);

export const operator = new Operator({
  userId: UserId.make("user_operator"),
  email: "operator@example.test",
});

/**
 * The store of a test: whether each environment is suspended, which were
 * purged, every call in order, and a switch to make the next calls fail.
 * Of the secrets key: the versions it runs with, how many secrets each
 * environment holds under an older one and how many do not decrypt, which
 * environments refuse and why, and how many were asked at once at most.
 */
export class TestStore extends Context.Service<
  TestStore,
  {
    readonly suspended: Ref.Ref<ReadonlyMap<EnvironmentId, DateTime.Utc>>;
    readonly purged: Ref.Ref<ReadonlyArray<EnvironmentId>>;
    readonly calls: Ref.Ref<ReadonlyArray<string>>;
    readonly broken: Ref.Ref<boolean>;
    readonly keys: Ref.Ref<{
      readonly sealing: number;
      readonly keys: ReadonlyArray<KeyInUse>;
    }>;
    readonly underOlderKey: Ref.Ref<ReadonlyMap<EnvironmentId, number>>;
    readonly unreadable: Ref.Ref<ReadonlyMap<EnvironmentId, number>>;
    readonly refusing: Ref.Ref<
      ReadonlyMap<EnvironmentId, NotAskedReason | "gone">
    >;
    readonly inFlight: Ref.Ref<number>;
    readonly mostAtOnce: Ref.Ref<number>;
  }
>()("@durablehooks/d1/test/TestStore") {
  static readonly layer = Layer.effect(
    TestStore,
    Effect.all({
      suspended: Ref.make<ReadonlyMap<EnvironmentId, DateTime.Utc>>(new Map()),
      purged: Ref.make<ReadonlyArray<EnvironmentId>>([]),
      calls: Ref.make<ReadonlyArray<string>>([]),
      broken: Ref.make(false),
      keys: Ref.make<{
        readonly sealing: number;
        readonly keys: ReadonlyArray<KeyInUse>;
      }>({
        sealing: 2,
        keys: [
          { version: 1, fingerprint: "1111aaaa2222bbbb" },
          { version: 2, fingerprint: "3333cccc4444dddd" },
        ],
      }),
      underOlderKey: Ref.make<ReadonlyMap<EnvironmentId, number>>(new Map()),
      unreadable: Ref.make<ReadonlyMap<EnvironmentId, number>>(new Map()),
      refusing: Ref.make<ReadonlyMap<EnvironmentId, NotAskedReason | "gone">>(
        new Map(),
      ),
      inFlight: Ref.make(0),
      mostAtOnce: Ref.make(0),
    }),
  );
}

const EnvironmentStoreTest = Layer.effect(
  EnvironmentStore,
  Effect.gen(function* () {
    const test = yield* TestStore;
    const call = (name: string, id: EnvironmentId) =>
      Effect.gen(function* () {
        yield* Ref.update(test.calls, (all) => [...all, `${name} ${id}`]);
        if (yield* Ref.get(test.broken)) {
          return yield* new PersistenceError({
            operation: `EnvironmentStore.${name}`,
            cause: "the store is down",
          });
        }
      });
    /** Records the call, and fails it as the environment refuses, if it does. */
    const refused = (name: string, id: EnvironmentId) =>
      Effect.gen(function* () {
        yield* Ref.update(test.calls, (all) => [...all, `${name} ${id}`]);
        const refusal = (yield* Ref.get(test.refusing)).get(id);
        if (refusal === "gone") {
          return yield* new EnvironmentStoreGone({ environmentId: id });
        }
        if (refusal !== undefined) {
          return yield* new EnvironmentStoreUnavailable({
            environmentId: id,
            reason: refusal,
          });
        }
      });
    return EnvironmentStore.of({
      suspend: (id) =>
        Effect.gen(function* () {
          yield* call("suspend", id);
          const now = yield* DateTime.now;
          return yield* Ref.modify(test.suspended, (all) => {
            const since = Option.getOrElse(
              Option.fromNullishOr(all.get(id)),
              () => now,
            );
            return [since, new Map([...all, [id, since]])];
          });
        }),
      resume: (id) =>
        Effect.gen(function* () {
          yield* call("resume", id);
          yield* Ref.update(
            test.suspended,
            (all) => new Map([...all].filter(([key]) => key !== id)),
          );
        }),
      purge: (id) =>
        Effect.gen(function* () {
          yield* call("purge", id);
          yield* Ref.update(test.purged, (all) => [...all, id]);
        }),
      secretsKeys: (id) =>
        Effect.gen(function* () {
          yield* refused("secretsKeys", id);
          return yield* Ref.get(test.keys);
        }),
      resealSecrets: (id) =>
        Effect.gen(function* () {
          const now = yield* Ref.updateAndGet(test.inFlight, (n) => n + 1);
          yield* Ref.update(test.mostAtOnce, (most) => Math.max(most, now));
          // Lets the others of the page start meanwhile.
          yield* Effect.yieldNow;
          yield* Ref.update(test.inFlight, (n) => n - 1);
          yield* refused("resealSecrets", id);
          // Re-encrypted once; a second time there is nothing to do.
          const resealed = yield* Ref.modify(test.underOlderKey, (all) => [
            all.get(id) ?? 0,
            new Map([...all].filter(([key]) => key !== id)),
          ]);
          return {
            resealed,
            unreadable: (yield* Ref.get(test.unreadable)).get(id) ?? 0,
          };
        }),
    });
  }),
);

/**
 * The control plane's use cases, and what the sign-in system asks, on the
 * real repositories and the real operator log, on one database, with the
 * operators a list says.
 */
export const controlPlaneLayerWith = <R = never>(
  operatorList: Layer.Layer<OperatorList>,
  /** What sends invitation mail, if the deployment sends mail. */
  mail: Layer.Layer<never, never, ControlDatabase | R> = Layer.empty,
  /** Whether sign-up is open to anyone (`DURABLEHOOKS_SIGNUP_OPEN`). */
  signUp: { readonly open: boolean } = { open: false },
) =>
  Layer.mergeAll(
    SignUpAllowlist.layer(configuredAllowlist),
    SignInPolicy.layer(configuredAllowlist, signUp),
    People.layer,
    TenantDirectory.layer,
    SecretsKeyRotation.layer,
    Find.layer,
  ).pipe(
    Layer.provideMerge(OperatorLog.layer),
    Layer.provide(Operators.layer.pipe(Layer.provide(operatorList))),
    Layer.provideMerge(
      Layer.mergeAll(
        SignUpAllowlistRepositoryD1.layer,
        PeopleRepositoryD1.layer,
        WorkspaceDirectoryRepositoryD1.layer,
        OperatorLogRepositoryD1.layer,
        EnvironmentRepositoryD1.layer,
        ApiKeyRepositoryD1.layer,
        SavedViewRepositoryD1.layer,
        InvitedAddressesD1.layer,
        EnvironmentStoreTest,
        mail,
      ),
    ),
    Layer.provideMerge(TestStore.layer),
    Layer.provideMerge(TestDatabaseWithSignIn),
    Layer.provide(SecureRandom.layerWebCrypto),
  );

/** A mailer that records each mail, and refuses while it is told to. */
export class Outbox extends Context.Service<
  Outbox,
  {
    readonly sent: Ref.Ref<ReadonlyArray<AccountMail>>;
    readonly refusing: Ref.Ref<boolean>;
  }
>()("@durablehooks/d1/test/Outbox") {
  static readonly layer = Layer.effect(
    Outbox,
    Effect.all({
      sent: Ref.make<ReadonlyArray<AccountMail>>([]),
      refusing: Ref.make(false),
    }),
  );

  /** The `Mailer`, into this outbox. */
  static readonly mailer = Layer.effect(
    Mailer,
    Effect.gen(function* () {
      const { sent, refusing } = yield* Outbox;
      return Mailer.of({
        send: (mail) =>
          Effect.gen(function* () {
            if (yield* Ref.get(refusing)) {
              return yield* new MailNotSent({ reason: "the sender refused" });
            }
            yield* Ref.update(sent, (mails) => [...mails, mail]);
          }),
      });
    }),
  );
}

/** Where the links in invitations lead, in these tests. */
export const dashboard = "https://www.example.test";

/** Invitation mail, into the `Outbox`, counted in the test's database. */
export const invitationMailLayer = InvitationMails.layer(dashboard).pipe(
  Layer.provide([InvitationMailRepositoryD1.layer, Outbox.mailer]),
);

/** The control plane, with the operators in `operatorsList`. */
export const controlPlaneLayer = controlPlaneLayerWith(
  OperatorList.fixed(operatorsList),
);

/** The same, on a deployment whose sign-up is open to anyone. */
export const openSignUpLayer = controlPlaneLayerWith(
  OperatorList.fixed(operatorsList),
  Layer.empty,
  { open: true },
);
