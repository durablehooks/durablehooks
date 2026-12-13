/**
 * The notifier's scheduled checks, each a read and a rule: what it reads
 * (the directory through tenancy's ports, the usage ledger through
 * `UsageReads`, the operator log, the operators' list, the canary), and
 * what it found, as `Found`s (docs/notices.md, "The checks"). The rules
 * and their thresholds are the notices context's (`Checks.ts` there); the
 * canary's is the report's own (`mayHaveStopped`, shared with the control
 * plane). This file only joins the reads to them, as the contexts may not
 * import each other.
 *
 * No operator is behind a check, and none is made up for one: the control
 * plane's use cases each take an `Operator` so that none runs without
 * one, so the checks read the repositories and the ledger directly, and
 * only counts, identifiers and names come out: never a webhook, an
 * address beyond a domain, or a usage report's message.
 *
 * Each check answers `None` when it had nothing to look at (a deployment
 * with no canary), and fails when a read failed: the job then leaves it
 * out of the run, so nothing it said before is called over (`Alerting`).
 */
import { mayHaveStopped } from "@durablehooks/api/Canary";
import { Canary } from "@durablehooks/api/CanaryClient";
import * as Rules from "@durablehooks/notices/domain/Checks";
import {
  CanaryDown,
  FailureSpike,
  type Found,
  OperatorActionStuck,
  OperatorListUnreadable,
  SignUpBurst,
  StorageNearLimit,
  VolumeSpike,
} from "@durablehooks/notices/domain/Found";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { OperatorLogRepository } from "@durablehooks/tenancy/application/OperatorLogRepository";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import { durableObjectStorageLimitBytes } from "@durablehooks/usage/domain/EnvironmentStorage";
import { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import * as UsageScope from "@durablehooks/usage/domain/UsageScope";
import type { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";
import { type DateTime, Effect, Option } from "effect";
import { FetchHttpClient } from "effect/http";

/** A window of whole hours, as the ledger is asked about one. */
export const rangeOf = (window: Rules.Window): UsageRange =>
  new UsageRange({ from: window.from, until: window.until, grain: "hour" });

/**
 * The names the directory has for these workspaces, by identifier; one it
 * no longer has is missing. One read, whatever the number.
 */
export const workspaceNames = Effect.fn("Checks.workspaceNames")(function* (
  ids: ReadonlyArray<string | null>,
) {
  const directory = yield* WorkspaceDirectoryRepository;
  const wanted = [
    ...new Set(ids.flatMap((id) => (id === null ? [] : [id]))),
  ].map((id) => WorkspaceId.make(id));
  const found = wanted.length === 0 ? [] : yield* directory.findMany(wanted);
  const names = new Map<string, string>(
    found.map((workspace) => [workspace.id, workspace.name]),
  );
  return (id: string | null): string | null =>
    id === null ? null : (names.get(id) ?? null);
});

/** Accounts made in the hour, by domain: a burst of one domain's. */
export const signUpBursts = Effect.fn("Checks.signUpBursts")(function* (
  hour: Rules.Window,
) {
  const people = yield* PeopleRepository;
  const domains = yield* people.signUpsByDomain({
    ...hour,
    atLeast: Rules.signUpBurstAtLeast,
  });
  return Option.some<ReadonlyArray<Found>>(
    domains
      .filter(({ count }) => Rules.isSignUpBurst(count))
      .map(
        ({ domain, count }) =>
          new SignUpBurst({
            domain,
            count,
            from: hour.from,
            until: hour.until,
          }),
      ),
  );
});

/** A workspace's webhooks over the hour against the hour before. */
export const volumeSpikes = Effect.fn("Checks.volumeSpikes")(function* (
  hour: Rules.Window,
) {
  const usage = yield* UsageReads;
  const range = rangeOf(hour);
  const busiest = (yield* usage.workspaces(range, {
    _tag: "Ranked",
    meter: "requests",
    limit: Rules.busiestRead,
  })).filter(
    (row) => Rules.meter(row.meters, "requests") >= Rules.volumeSpikeFloor,
  );
  if (busiest.length === 0) {
    return Option.some<ReadonlyArray<Found>>([]);
  }
  const listed = busiest.flatMap((row) =>
    row.workspaceId === null ? [] : [row.workspaceId],
  );
  const before = new Map<string | null, number>(
    listed.length === 0
      ? []
      : (yield* usage.workspaces(range.previous, {
          _tag: "Listed",
          workspaceIds: listed,
        })).map((row) => [
          row.workspaceId,
          Rules.meter(row.meters, "requests"),
        ]),
  );
  // The environments with no workspace are one group, asked for apart.
  if (busiest.some((row) => row.workspaceId === null)) {
    const totals = yield* usage.totals(UsageScope.unattributed, range.previous);
    before.set(null, Rules.meter(totals, "requests"));
  }
  const spikes = busiest
    .map((row) => ({
      workspaceId: row.workspaceId,
      requests: Rules.meter(row.meters, "requests"),
      previousRequests: before.get(row.workspaceId) ?? 0,
    }))
    .filter(Rules.isVolumeSpike);
  const nameOf = yield* workspaceNames(spikes.map((row) => row.workspaceId));
  return Option.some<ReadonlyArray<Found>>(
    spikes.map(
      (row) =>
        new VolumeSpike({
          ...row,
          workspaceName: nameOf(row.workspaceId),
          from: hour.from,
          until: hour.until,
        }),
    ),
  );
});

/**
 * The workspaces with the most attempts in the hour, the dispatcher's and
 * machines', whose attempts mostly failed.
 */
export const failureSpikes = Effect.fn("Checks.failureSpikes")(function* (
  hour: Rules.Window,
) {
  const usage = yield* UsageReads;
  const range = rangeOf(hour);
  const ranked = (meter: string) =>
    usage.workspaces(range, {
      _tag: "Ranked",
      meter,
      limit: Rules.busiestRead,
    });
  // Each row holds every meter of its workspace, so one found by either
  // ranking is the same row.
  const rows = new Map<string | null, WorkspaceUsage>();
  for (const row of [
    ...(yield* ranked("attempts")),
    ...(yield* ranked("relay_attempts")),
  ]) {
    rows.set(row.workspaceId, row);
  }
  const failing = [...rows.values()].filter((row) =>
    Rules.isFailureSpike(row.meters),
  );
  const nameOf = yield* workspaceNames(failing.map((row) => row.workspaceId));
  return Option.some<ReadonlyArray<Found>>(
    failing.map(
      (row) =>
        new FailureSpike({
          workspaceId: row.workspaceId,
          workspaceName: nameOf(row.workspaceId),
          attempts: Rules.allAttempts(row.meters),
          failedAttempts: Rules.failedAttempts(row.meters),
          from: hour.from,
          until: hour.until,
        }),
    ),
  );
});

/** The environments whose newest size reading is near the limit. */
export const storageNearLimit = Effect.fn("Checks.storageNearLimit")(
  function* () {
    const usage = yield* UsageReads;
    const environments = yield* EnvironmentRepository;
    const near = (yield* usage.largestStorage(Rules.largestRead)).filter(
      (reading) =>
        Rules.isNearStorageLimit(reading.bytes, durableObjectStorageLimitBytes),
    );
    if (near.length === 0) {
      return Option.some<ReadonlyArray<Found>>([]);
    }
    const records = new Map(
      (yield* environments.findMany(
        near.map((reading) => reading.environmentId),
      )).map((environment) => [environment.id, environment]),
    );
    const nameOf = yield* workspaceNames(
      near.map(
        (reading) =>
          records.get(reading.environmentId)?.workspaceId ??
          reading.workspaceId,
      ),
    );
    return Option.some<ReadonlyArray<Found>>(
      near.map((reading) => {
        const record = records.get(reading.environmentId);
        const workspaceId = record?.workspaceId ?? reading.workspaceId;
        return new StorageNearLimit({
          environmentId: reading.environmentId,
          name: record?.name ?? null,
          slug: record?.slug ?? null,
          local: record !== undefined && record.localTo !== null,
          workspaceId,
          workspaceName: nameOf(workspaceId),
          bytes: reading.bytes,
          limitBytes: durableObjectStorageLimitBytes,
          readAt: reading.readAt,
        });
      }),
    );
  },
);

/** Usage reports the ledger could not record in the hour. */
export const reportsNotRecorded = Effect.fn("Checks.reportsNotRecorded")(
  function* (hour: Rules.Window) {
    const usage = yield* UsageReads;
    const letters = yield* usage.deadLetters(Rules.deadLettersRead);
    const found = Rules.reportsNotRecorded(
      hour,
      letters.recent,
      Rules.deadLettersRead,
    );
    return Option.some<ReadonlyArray<Found>>(found === null ? [] : [found]);
  },
);

/** How many of the newest `started` rows of the log are read for stuck ones. */
const startedRead = 50;

/** Operators' actions whose end was never written. */
export const stuckActions = Effect.fn("Checks.stuckActions")(function* (
  now: DateTime.Utc,
) {
  const log = yield* OperatorLogRepository;
  const started = yield* log.list({
    limit: startedRead,
    before: undefined,
    outcome: "started",
  });
  return Option.some<ReadonlyArray<Found>>(
    started
      .filter((action) => Rules.isStuck(now, action))
      .map(
        (action) =>
          new OperatorActionStuck({
            entryId: action.id,
            operatorEmail: action.operatorEmail,
            action: action.action,
            startedAt: action.at,
          }),
      ),
  );
});

/**
 * Whether the operators' list can be read, as the admin and API Workers
 * read it. A read that fails is the finding; it is never a failure of the
 * check, which has looked and found it cannot read the list.
 */
export const operatorList = Effect.fn("Checks.operatorList")(function* () {
  const list = yield* OperatorList;
  return yield* list.read.pipe(
    Effect.as(Option.some<ReadonlyArray<Found>>([])),
    Effect.catchCause((cause) =>
      Effect.logWarning("the operators' list could not be read", cause).pipe(
        Effect.as(
          Option.some<ReadonlyArray<Found>>([new OperatorListUnreadable({})]),
        ),
      ),
    ),
  );
});

/**
 * Whether the canary is up: readable, and checking within the rule the
 * control plane's Canary screen uses. When it last sent is not asked: it
 * sends only when someone runs it, so a canary nobody has run is up. `None` when the deployment
 * has no canary, so a canary taken away is never said to be back.
 */
export const canary = Effect.fn("Checks.canary")(function* (now: DateTime.Utc) {
  const reader = yield* Canary;
  return yield* reader.report.pipe(
    // Distinguish scheduled probes from operator reads of the same report.
    Effect.provideService(FetchHttpClient.RequestInit, {
      headers: { "user-agent": "Durablehooks-Notifier" },
    }),
    Effect.map(({ report }): Option.Option<ReadonlyArray<Found>> => {
      if (report === null) {
        return Option.none();
      }
      return Option.some(
        mayHaveStopped(now, report)
          ? [
              new CanaryDown({
                state: "silent",
                lastCheckedAt: report.lastCheckedAt,
                message: null,
              }),
            ]
          : [],
      );
    }),
    Effect.catchTag("CanaryUnreadable", (unreadable) =>
      Effect.succeed(
        Option.some<ReadonlyArray<Found>>([
          new CanaryDown({
            state: unreadable.reason,
            lastCheckedAt: null,
            message: unreadable.message,
          }),
        ]),
      ),
    ),
  );
});
