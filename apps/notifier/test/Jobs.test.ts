/**
 * The notifier's scheduled jobs, run by hand at a moment the `TestClock`
 * sets, over stand-ins for what they read: which checks ran, over which
 * hour, and what each found, as `Alerting` is given it; that a check whose
 * read fails is left out and the others still run; that a deployment with
 * no canary has no canary check; that findings which cannot be said, a
 * roll-up that fails, or threads that cannot be forgotten, end nothing
 * else; and the daily digest's figures, from the ledger and the
 * directory, put on the notices queue; and the threads kept in Slack
 * forgotten after 30 days, hourly. The rules themselves
 * are tested in the notices context; the reads in `adapters/d1`.
 */
import { describe, expect } from "bun:test";
import {
  CanaryReading,
  CanaryUnreadable,
} from "@durablehooks/api/CanaryReading";
import { CanaryReport } from "@durablehooks/api/Canary";
import { Canary } from "@durablehooks/api/CanaryClient";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Alerting,
  type CheckRun,
} from "@durablehooks/notices/application/Alerting";
import { Announcer } from "@durablehooks/notices/application/Announcer";
import { ErrorAlerts } from "@durablehooks/notices/application/ErrorAlerts";
import { Notices } from "@durablehooks/notices/application/Notices";
import { Threads } from "@durablehooks/notices/application/Threads";
import type { Found } from "@durablehooks/notices/domain/Found";
import type { Notice } from "@durablehooks/notices/domain/Notice";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { OperatorLogRepository } from "@durablehooks/tenancy/application/OperatorLogRepository";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import {
  ActionName,
  OperatorAction,
  OperatorActionId,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import {
  DisplayName,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { it } from "@durablehooks/testing/it";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import { ActiveCounts } from "@durablehooks/usage/domain/ActiveCounts";
import { DeadLetter, DeadLetters } from "@durablehooks/usage/domain/DeadLetter";
import { EnvironmentStorage } from "@durablehooks/usage/domain/EnvironmentStorage";
import type { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";
import { DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import * as Jobs from "../src/Jobs.ts";

/** Ten past ten: the hourly checks count nine to ten. */
const now = DateTime.makeUnsafe("2026-12-01T10:10:00Z");
const iso = (at: DateTime.Utc) => DateTime.formatIso(at);
const at = (text: string) => DateTime.makeUnsafe(text);

/** A service with only the methods a test gives it: any other dies. */
const only = <S extends object>(given: Partial<S>): S =>
  new Proxy(given, {
    get: (target, key) =>
      key in target
        ? target[key as keyof typeof target]
        : () => Effect.die(`not asked: ${String(key)}`),
  }) as S;

const down = (operation: string) =>
  Effect.fail(new PersistenceError({ operation, cause: "down" }));

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const smallId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD");

const production = new Environment({
  id: environmentId,
  workspaceId: WorkspaceId.make("org_1"),
  slug: EnvironmentSlug.make("k3v8q2p4m7x9"),
  name: DisplayName.make("production"),
  createdAt: at("2026-11-01T00:00:00Z"),
  suspendedAt: null,
  machine: null,
  localTo: null,
});

const summary = (id: string, name: string) =>
  new WorkspaceSummary({
    id: WorkspaceId.make(id),
    name,
    createdAt: at("2026-11-01T00:00:00Z"),
    memberCount: 1,
    environmentCount: 1,
  });

const usage = (workspaceId: string | null, meters: Record<string, number>) =>
  new WorkspaceUsage({ workspaceId, meters, activeEnvironments: 1 });

/** What the stand-ins were asked, for the tests to read. */
interface Asked {
  readonly windows: Array<string>;
}

/**
 * The stand-ins for everything the jobs read, as a quiet, healthy service
 * would answer, with `overrides` in place of any of them.
 */
const world = (
  overrides: {
    readonly usage?: Partial<UsageReads["Service"]>;
    readonly people?: Partial<PeopleRepository["Service"]>;
    readonly log?: Partial<OperatorLogRepository["Service"]>;
    readonly operators?: OperatorList["Service"]["read"];
    readonly canary?: Canary["Service"]["report"];
    readonly raise?: Alerting["Service"]["raise"];
    readonly rollUp?: ErrorAlerts["Service"]["rollUp"];
    readonly forgetThreads?: Threads["Service"]["forgetOpenedBefore"];
  } = {},
) => {
  /** The hourly job's three steps after its checks, in the order asked. */
  const steps: Array<"raise" | "rollUp" | "forget" | "retryEdits"> = [];
  const step = (name: (typeof steps)[number]) =>
    Effect.sync(() => steps.push(name));
  const runs: Array<CheckRun> = [];
  const rolledUp: Array<string> = [];
  const threadsBefore: Array<string> = [];
  const sent: Array<Notice> = [];
  const asked: Asked = { windows: [] };
  const layer = Layer.mergeAll(
    Layer.succeed(
      Announcer,
      only<Announcer["Service"]>({ retryRetirements: step("retryEdits") }),
    ),
    Layer.succeed(
      Alerting,
      Alerting.of({
        raise: (run) =>
          Effect.andThen(
            step("raise"),
            overrides.raise?.(run) ??
              Effect.sync(() => {
                runs.push(run);
                return { said: [], recovered: [], forgotten: [] };
              }),
          ),
      }),
    ),
    Layer.succeed(
      Notices,
      Notices.of({ send: (notice) => Effect.sync(() => sent.push(notice)) }),
    ),
    Layer.succeed(
      ErrorAlerts,
      only<ErrorAlerts["Service"]>({
        rollUp: Effect.andThen(
          step("rollUp"),
          overrides.rollUp ??
            Effect.sync(() => {
              rolledUp.push(iso(now));
              return { said: [], forgotten: [] };
            }),
        ),
      }),
    ),
    Layer.succeed(
      Threads,
      only<Threads["Service"]>({
        forgetOpenedBefore: (before) =>
          Effect.andThen(
            step("forget"),
            overrides.forgetThreads?.(before) ??
              Effect.sync(() => threadsBefore.push(iso(before))),
          ),
      }),
    ),
    Layer.succeed(
      UsageReads,
      only<UsageReads["Service"]>({
        workspaces: (range: UsageRange) =>
          Effect.sync(() => {
            asked.windows.push(`${iso(range.from)}/${iso(range.until)}`);
            return [];
          }),
        largestStorage: () => Effect.succeed([]),
        deadLetters: () =>
          Effect.succeed(new DeadLetters({ total: 0, recent: [] })),
        ...overrides.usage,
      }),
    ),
    Layer.succeed(
      PeopleRepository,
      only<PeopleRepository["Service"]>({
        signUpsByDomain: (query) =>
          Effect.sync(() => {
            asked.windows.push(`${iso(query.from)}/${iso(query.until)}`);
            return [];
          }),
        ...overrides.people,
      }),
    ),
    Layer.succeed(
      OperatorLogRepository,
      only<OperatorLogRepository["Service"]>({
        list: () => Effect.succeed([]),
        ...overrides.log,
      }),
    ),
    Layer.succeed(
      WorkspaceDirectoryRepository,
      only<WorkspaceDirectoryRepository["Service"]>({
        findMany: (ids) =>
          Effect.succeed(
            [summary("org_1", "Acme"), summary("org_3", "Initech")].filter(
              (workspace) => ids.includes(workspace.id),
            ),
          ),
        count: ({ createdSince }) =>
          Effect.succeed({
            total: 17,
            // One made the day before the digest's, two in its day, none since.
            created:
              DateTime.toEpochMillis(createdSince) <
              DateTime.toEpochMillis(at("2026-11-30T08:00:00Z"))
                ? 3
                : DateTime.toEpochMillis(createdSince) <
                    DateTime.toEpochMillis(at("2026-12-01T08:00:00Z"))
                  ? 2
                  : 0,
          }),
      }),
    ),
    Layer.succeed(
      EnvironmentRepository,
      only<EnvironmentRepository["Service"]>({
        findMany: (ids) =>
          Effect.succeed(ids.includes(environmentId) ? [production] : []),
        count: () => Effect.succeed({ total: 30, suspended: 1 }),
      }),
    ),
    Layer.succeed(
      OperatorList,
      OperatorList.of({
        read: overrides.operators ?? Effect.succeed("operator@example.test"),
      }),
    ),
    Layer.succeed(
      Canary,
      only<Canary["Service"]>({
        report:
          overrides.canary ??
          Effect.succeed(new CanaryReading({ report: null })),
      }),
    ),
  );
  const run = <A, E>(job: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(now));
      return yield* job.pipe(Effect.provide(layer));
    });
  return { run, runs, sent, asked, rolledUp, threadsBefore, steps };
};

/** What a run found, by kind. */
const kinds = (found: ReadonlyArray<Found>) => found.map((each) => each._tag);

describe("the hourly job", () => {
  it.effect(
    "rolls the errors up after the checks, and a roll-up that fails ends nothing else",
    () =>
      Effect.gen(function* () {
        const { run, runs, steps, threadsBefore } = world({
          rollUp: down("ErrorCooldowns.list"),
        });
        yield* run(Jobs.hourly);
        expect(steps).toEqual(["raise", "rollUp", "forget"]);
        expect(runs).toHaveLength(1);
        expect(threadsBefore).toHaveLength(1);
      }),
  );

  it.effect(
    "checks whose findings cannot be said end nothing else: the roll-up and the forgetting still run",
    () =>
      Effect.gen(function* () {
        const { run, steps, rolledUp, threadsBefore } = world({
          raise: () => down("CooldownRepository.list"),
        });
        yield* run(Jobs.hourly);
        expect(steps).toEqual(["raise", "rollUp", "forget"]);
        expect(rolledUp).toHaveLength(1);
        expect(threadsBefore).toHaveLength(1);
      }),
  );

  it.effect("old threads that cannot be forgotten end nothing else", () =>
    Effect.gen(function* () {
      const { run, runs, rolledUp, steps } = world({
        forgetThreads: () => down("Threads.forgetOpenedBefore"),
      });
      yield* run(Jobs.hourly);
      expect(steps).toEqual(["raise", "rollUp", "forget"]);
      expect(runs).toHaveLength(1);
      expect(rolledUp).toHaveLength(1);
    }),
  );

  it.effect(
    "runs every hourly check over the hour just ended, and says what a quiet hour found: nothing",
    () =>
      Effect.gen(function* () {
        const { run, runs, asked, rolledUp, threadsBefore } = world();
        yield* run(Jobs.hourly);
        expect(rolledUp).toEqual([iso(now)]);
        // The threads kept in Slack, forgotten once 30 days old.
        expect(threadsBefore).toEqual(["2026-11-01T10:10:00.000Z"]);
        expect(runs).toEqual([
          {
            ran: [
              "sign-up-burst",
              "volume-spike",
              "failure-spike",
              "storage",
              "reports-not-recorded",
              "stuck-action",
            ],
            found: [],
          },
        ]);
        expect(new Set(asked.windows)).toEqual(
          new Set(["2026-12-01T09:00:00.000Z/2026-12-01T10:00:00.000Z"]),
        );
      }),
  );

  it.effect(
    "finds a burst, the spikes, storage near the limit, reports not recorded and a stuck action",
    () =>
      Effect.gen(function* () {
        const hour = "2026-12-01T09:00:00.000Z";
        const { run, runs } = world({
          people: {
            signUpsByDomain: () =>
              Effect.succeed([
                { domain: "example.com", count: 6 },
                // The read was asked for at least five: a smaller one is not.
                { domain: "small.test", count: 2 },
              ]),
          },
          usage: {
            workspaces: (range, selection) =>
              Effect.succeed(
                selection._tag === "Listed"
                  ? // The hour before, for the busiest.
                    [
                      usage("org_1", { requests: 100 }),
                      usage("org_2", { requests: 1_000 }),
                    ]
                  : iso(range.from) !== hour
                    ? []
                    : selection.meter === "requests"
                      ? [
                          usage("org_1", { requests: 5_000 }),
                          usage(null, { requests: 2_000 }),
                          usage("org_2", { requests: 1_500 }),
                          usage("org_4", { requests: 999 }),
                        ]
                      : selection.meter === "attempts"
                        ? [usage("org_3", { attempts: 150, delivered: 10 })]
                        : [
                            usage("org_3", { attempts: 150, delivered: 10 }),
                            usage("org_5", {
                              relay_attempts: 100,
                              delivered: 90,
                            }),
                          ],
              ),
            totals: () => Effect.succeed({}),
            largestStorage: () =>
              Effect.succeed([
                new EnvironmentStorage({
                  environmentId,
                  workspaceId: "org_1",
                  bytes: 9_000_000_000,
                  readAt: at("2026-12-01T09:55:00Z"),
                }),
                new EnvironmentStorage({
                  environmentId: smallId,
                  workspaceId: "org_1",
                  bytes: 1_000_000,
                  readAt: at("2026-12-01T09:55:00Z"),
                }),
              ]),
            deadLetters: () =>
              Effect.succeed(
                new DeadLetters({
                  total: 4,
                  recent: [
                    new DeadLetter({
                      id: "msg_1",
                      at: at("2026-12-01T09:30:00Z"),
                      environmentId,
                      reason: "the queue gave up on it",
                      message: '{"counts":"never shown"}',
                    }),
                  ],
                }),
              ),
          },
          log: {
            list: () =>
              Effect.succeed([
                new OperatorAction({
                  id: OperatorActionId.make("opa_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
                  at: at("2026-12-01T09:30:00Z"),
                  operatorUserId: UserId.make("usr_op"),
                  operatorEmail: "op@example.test",
                  action: ActionName.make("environment.delete"),
                  target: null,
                  reason: null,
                  outcome: "started",
                  endedAt: null,
                }),
                // Still going: not stuck yet.
                new OperatorAction({
                  id: OperatorActionId.make("opa_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
                  at: at("2026-12-01T10:05:00Z"),
                  operatorUserId: UserId.make("usr_op"),
                  operatorEmail: "op@example.test",
                  action: ActionName.make("environment.suspend"),
                  target: null,
                  reason: null,
                  outcome: "started",
                  endedAt: null,
                }),
              ]),
          },
        });
        yield* run(Jobs.hourly);
        const [{ found } = { found: [] }] = runs;
        expect(kinds(found)).toEqual([
          "SignUpBurst",
          "VolumeSpike",
          "VolumeSpike",
          "FailureSpike",
          "StorageNearLimit",
          "ReportsNotRecorded",
          "OperatorActionStuck",
        ]);
        const [burst, acme, unattributed, failing, storage, letters, stuck] =
          found;
        expect(burst).toMatchObject({ domain: "example.com", count: 6 });
        expect(acme).toMatchObject({
          workspaceId: "org_1",
          workspaceName: "Acme",
          requests: 5_000,
          previousRequests: 100,
        });
        expect(unattributed).toMatchObject({
          workspaceId: null,
          workspaceName: null,
          requests: 2_000,
          previousRequests: 0,
        });
        expect(failing).toMatchObject({
          workspaceId: "org_3",
          workspaceName: "Initech",
          attempts: 150,
          failedAttempts: 140,
        });
        expect(storage).toMatchObject({
          environmentId,
          name: "production",
          slug: "k3v8q2p4m7x9",
          workspaceName: "Acme",
          local: false,
        });
        expect(letters).toMatchObject({ count: 1, environments: 1 });
        expect(JSON.stringify(letters)).not.toContain("never shown");
        expect(stuck).toMatchObject({
          operatorEmail: "op@example.test",
          action: "environment.delete",
        });
      }),
  );

  it.effect("leaves out a check whose read failed, and runs the rest", () =>
    Effect.gen(function* () {
      const { run, runs } = world({
        usage: {
          largestStorage: () => down("LedgerRepository.largestStorage"),
        },
        people: {
          signUpsByDomain: () => down("PeopleRepository.signUpsByDomain"),
        },
      });
      yield* run(Jobs.hourly);
      expect(runs[0]?.ran).toEqual([
        "volume-spike",
        "failure-spike",
        "reports-not-recorded",
        "stuck-action",
      ]);
    }),
  );

  it.effect("never fails, even when what was found cannot be said", () =>
    Effect.gen(function* () {
      const { run } = world();
      yield* run(
        Jobs.hourly.pipe(
          Effect.provideService(
            Alerting,
            Alerting.of({
              raise: () => down("CooldownRepository.list"),
            }),
          ),
        ),
      );
    }),
  );
});

describe("the five-minute job", () => {
  it.effect(
    "on a deployment with no canary, checks only the operators' list",
    () =>
      Effect.gen(function* () {
        const { run, runs, steps } = world();
        yield* run(Jobs.everyFiveMinutes);
        expect(steps).toContain("retryEdits");
        expect(runs).toEqual([{ ran: ["operators"], found: [] }]);
      }),
  );

  it.effect("finds an operators' list that cannot be read", () =>
    Effect.gen(function* () {
      const { run, runs } = world({
        operators: down("OperatorList.read"),
      });
      yield* run(Jobs.everyFiveMinutes);
      expect(runs[0]?.ran).toContain("operators");
      expect(kinds(runs[0]?.found ?? [])).toEqual(["OperatorListUnreadable"]);
    }),
  );

  const report = (lastSentAt: string | null, lastCheckedAt: string | null) =>
    new CanaryReport({
      generatedAt: now,
      target: { api: "https://api.example.test", environmentId: "env_1" },
      from: at("2026-11-30T11:00:00Z"),
      until: now,
      lastSentAt: lastSentAt === null ? null : at(lastSentAt),
      lastCheckedAt: lastCheckedAt === null ? null : at(lastCheckedAt),
      sent: 0,
      right: 0,
      open: 0,
      wrong: 0,
      firstAttemptMillis: null,
      repeats: 0,
      scenarios: [],
    });

  it.effect(
    "finds a canary that has not checked for more than five minutes, by the control plane's rule",
    () =>
      Effect.gen(function* () {
        const { run, runs } = world({
          canary: Effect.succeed(
            new CanaryReading({
              report: report("2026-12-01T10:09:00Z", "2026-12-01T10:04:59Z"),
            }),
          ),
        });
        yield* run(Jobs.everyFiveMinutes);
        expect(runs[0]?.ran).toEqual(["operators", "canary"]);
        expect(runs[0]?.found).toMatchObject([
          { _tag: "CanaryDown", state: "silent" },
        ]);
      }),
  );

  it.effect("finds nothing for a canary that is checking", () =>
    Effect.gen(function* () {
      const { run, runs } = world({
        canary: Effect.succeed(
          new CanaryReading({
            report: report("2026-12-01T10:09:00Z", "2026-12-01T10:05:00Z"),
          }),
        ),
      });
      yield* run(Jobs.everyFiveMinutes);
      expect(runs[0]).toEqual({ ran: ["operators", "canary"], found: [] });
    }),
  );

  it.effect(
    "finds nothing for a canary nobody has run lately, or ever: it sends only when run, and is still checking",
    () =>
      Effect.gen(function* () {
        for (const lastSentAt of [null, "2026-11-28T10:00:00Z"]) {
          const { run, runs } = world({
            canary: Effect.succeed(
              new CanaryReading({
                report: report(lastSentAt, "2026-12-01T10:09:00Z"),
              }),
            ),
          });
          yield* run(Jobs.everyFiveMinutes);
          expect(runs[0]).toEqual({ ran: ["operators", "canary"], found: [] });
        }
      }),
  );

  it.effect("finds a canary that cannot be read, and why", () =>
    Effect.gen(function* () {
      const { run, runs } = world({
        canary: Effect.fail(
          new CanaryUnreadable({
            reason: "refused",
            message: "The canary refused this deployment's token.",
          }),
        ),
      });
      yield* run(Jobs.everyFiveMinutes);
      expect(runs[0]?.found).toMatchObject([
        {
          _tag: "CanaryDown",
          state: "refused",
          message: "The canary refused this deployment's token.",
        },
      ]);
    }),
  );
});

describe("the daily job", () => {
  it.effect(
    "puts the digest of the 24 hours to the hour on the queue, against the 24 before",
    () =>
      Effect.gen(function* () {
        const day = "2026-11-30T08:00:00.000Z";
        const { run, sent } = world({
          usage: {
            totals: (_scope, range) =>
              Effect.succeed(
                iso(range.from) === day
                  ? {
                      requests: 1_204,
                      delivered: 1_100,
                      failed: 20,
                      attempts: 1_000,
                      relay_attempts: 180,
                    }
                  : { requests: 1_368, delivered: 1_300, attempts: 1_350 },
              ),
            active: (_scope, range) =>
              Effect.succeed(
                new ActiveCounts({
                  environments: 9,
                  workspaces: iso(range.from) === day ? 4 : 3,
                }),
              ),
            workspaces: () =>
              Effect.succeed([
                usage("org_1", { requests: 800 }),
                usage("org_gone", { requests: 300 }),
                usage(null, { requests: 104 }),
              ]),
          },
          people: {
            count: ({ createdSince }) =>
              Effect.succeed({
                total: 42,
                created:
                  iso(createdSince) === "2026-11-29T08:00:00.000Z"
                    ? 7
                    : iso(createdSince) === day
                      ? 4
                      : 1,
              }),
          },
        });
        // Ten past eight, when the daily job runs.
        yield* run(
          Effect.gen(function* () {
            yield* TestClock.setTime(
              DateTime.toEpochMillis(at("2026-12-01T08:10:00Z")),
            );
            yield* Jobs.daily;
          }),
        );
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
          _tag: "Digest",
          from: at(day),
          until: at("2026-12-01T08:00:00Z"),
          // 4 made since the day began, 1 since it ended; 7 since the day before.
          signUps: { now: 3, before: 3 },
          workspacesCreated: { now: 2, before: 1 },
          activeWorkspaces: { now: 4, before: 3 },
          requests: { now: 1_204, before: 1_368 },
          delivered: { now: 1_100, before: 1_300 },
          failed: { now: 20, before: 0 },
          attempts: { now: 1_180, before: 1_350 },
          busiest: [
            { workspaceId: "org_1", name: "Acme", requests: 800 },
            { workspaceId: "org_gone", name: null, requests: 300 },
            { workspaceId: null, name: null, requests: 104 },
          ],
          people: 42,
          workspaces: 17,
          environments: 30,
        });
      }),
  );

  it.effect(
    "sends nothing, and does not fail, when the ledger cannot be read",
    () =>
      Effect.gen(function* () {
        const { run, sent } = world({
          usage: { totals: () => down("LedgerRepository.totals") },
        });
        yield* run(Jobs.daily);
        expect(sent).toEqual([]);
      }),
  );
});
