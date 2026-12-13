/**
 * Values the dashboard's tests share: an environment and its workspace, a
 * person, a time, some rows.
 */
import { AlertsView } from "@durablehooks/api/Alerts";
import { BillingOff, PlanUsage } from "@durablehooks/api/Billing";
import { Presence } from "@durablehooks/api/Presence";
import {
  SourceOverview,
  SourcesOverview,
  verifyOf,
} from "@durablehooks/api/Sources";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Activity } from "@durablehooks/delivery/application/Activity";
import { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import {
  DeliveryReplayPlan,
  type ReplayRefusal,
  ReplayPlan,
  ReplayTarget,
} from "@durablehooks/delivery/application/ReplayConditions";
import { RequestListEntry } from "@durablehooks/api/Verdicts";
import {
  Attempt,
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { IssuePage } from "@durablehooks/delivery/application/IssuePage";
import { Issue } from "@durablehooks/delivery/domain/Issue";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Added } from "@durablehooks/routing/domain/Added";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Schema } from "effect";
import { Viewer } from "../../src/app/domain/Viewer.ts";

export const environmentId = EnvironmentId.make(
  "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
);
export const now = DateTime.makeUnsafe("2026-11-27T12:00:00Z");

const ulid = (index: number): string =>
  `01M8E3EC4TV8ZV9Y0EM9DK42${String(index).padStart(2, "0")}`;

export const requestId = (index: number) =>
  RequestId.make(`req_${ulid(index)}`);
export const deliveryId = (index: number) =>
  DeliveryId.make(`dlv_${ulid(index)}`);

export const request = (
  index: number,
  overrides: Partial<RequestListEntry> = {},
): RequestListEntry =>
  new RequestListEntry({
    id: requestId(index),
    environmentId,
    receivedAt: DateTime.makeUnsafe("2026-11-27T11:59:19Z"),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    contentType: "application/json",
    bodySize: 1229,
    deliveries: { pending: 0, delivered: 2, failed: 0 },
    ...overrides,
  });

/**
 * A failed delivery, unless told otherwise. One told it is pending is
 * pending as a delivery is: with no attempt yet, and due a look when it is
 * ready, or half a minute after it was made.
 */
export const delivery = (
  index: number,
  overrides: Partial<Delivery> = {},
): Delivery =>
  new Delivery({
    id: deliveryId(index),
    environmentId,
    requestId: requestId(index),
    source: "clerk",
    destination: "user-sync",
    url: "https://api.acme.test/webhooks/clerk",
    timeoutSeconds: 30,
    status: "failed",
    createdAt: DateTime.makeUnsafe("2026-11-27T11:54:00Z"),
    completedAt: DateTime.makeUnsafe("2026-11-27T11:54:01Z"),
    readyAt: DateTime.makeUnsafe("2026-11-27T11:54:00Z"),
    attemptCount: 1,
    retries: 0,
    lastOutcome: "Responded",
    lastDurationMillis: 212,
    responseStatus: 500,
    dueAt: null,
    claimedUntil: null,
    ...(overrides.status === "pending"
      ? {
          completedAt: null,
          attemptCount: 0,
          dueAt:
            overrides.readyAt ?? DateTime.makeUnsafe("2026-11-27T11:54:30Z"),
        }
      : {}),
    ...overrides,
  });

/** An answer of `status`, with `body` as what the destination said. */
export const answered = (status: number, body = ""): AttemptOutcome =>
  new Responded({
    status,
    contentType: "application/json",
    bodyExcerpt: new TextEncoder().encode(body),
  });

/** Attempt `number` of delivery `index`, started at `startedAt`. */
export const attempt = (
  index: number,
  number: number,
  overrides: Partial<Attempt> = {},
): Attempt =>
  new Attempt({
    id: AttemptId.make(`att_${ulid(index).slice(0, -2)}${number}${index % 10}`),
    deliveryId: deliveryId(index),
    number,
    url: "https://api.acme.test/webhooks/clerk",
    startedAt: DateTime.makeUnsafe("2026-11-27T11:54:00Z"),
    durationMillis: 184,
    outcome: answered(503),
    ...overrides,
  });

/**
 * Delivery `index` waiting for a retry: two attempts failed with 503, a
 * minute apart, and the next is at 12:04:00, four minutes after `now`.
 */
export const retrying = (index: number): DeliveryDetail =>
  new DeliveryDetail({
    delivery: delivery(index, {
      status: "pending",
      completedAt: null,
      attemptCount: 2,
      retries: 2,
      responseStatus: 503,
      readyAt: DateTime.makeUnsafe("2026-11-27T12:04:00Z"),
      dueAt: DateTime.makeUnsafe("2026-11-27T12:04:00Z"),
    }),
    attempts: [
      attempt(index, 1, {
        startedAt: DateTime.makeUnsafe("2026-11-27T11:54:00Z"),
        durationMillis: 1000,
      }),
      attempt(index, 2, {
        startedAt: DateTime.makeUnsafe("2026-11-27T11:55:01Z"),
        durationMillis: 1000,
      }),
    ],
  });

type ActivityFields = ConstructorParameters<typeof Activity>[0];

/**
 * Unless said, every failure the window saw is failed still, everywhere:
 * nothing was replayed. A `null` given is kept, as not known.
 */
const failedStill = <
  Row extends { readonly failed: number; readonly stillFailed?: number | null },
>(
  row: Row,
): Row => ({
  ...row,
  stillFailed: row.stillFailed === undefined ? row.failed : row.stillFailed,
});

export const activity = (overrides: Partial<ActivityFields> = {}): Activity => {
  const fields = activityFields(overrides);
  return new Activity({
    ...failedStill(fields),
    sources: fields.sources.map(failedStill),
    destinations: fields.destinations.map(failedStill),
  });
};

const activityFields = (
  overrides: Partial<ActivityFields>,
): ActivityFields => ({
  window: "24h",
  from: DateTime.makeUnsafe("2026-11-26T13:00:00Z"),
  until: DateTime.makeUnsafe("2026-11-27T13:00:00Z"),
  stepMillis: 3_600_000,
  received: 12_482,
  receivedBefore: 11_547,
  delivered: 13_904,
  failed: 40,
  retried: 0,
  pending: 3,
  responseMillis: { median: 142, p95: 611 },
  steps: [
    {
      at: DateTime.makeUnsafe("2026-11-27T11:00:00Z"),
      delivered: 600,
      failed: 14,
      retried: 0,
    },
    {
      at: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
      delivered: 300,
      failed: 0,
      retried: 0,
    },
  ],
  sources: [
    {
      source: "stripe",
      received: 8214,
      delivered: 9000,
      failed: 0,
      retried: 0,
    },
    {
      source: "clerk",
      received: 1112,
      delivered: 1075,
      failed: 37,
      retried: 0,
    },
    { source: "linear", received: 3, delivered: 0, failed: 0, retried: 0 },
  ],
  destinations: [
    { destination: "user-sync", delivered: 1075, failed: 37, retried: 0 },
    { destination: "crm-import", delivered: 400, failed: 3, retried: 0 },
    { destination: "billing-api", delivered: 8000, failed: 0, retried: 0 },
  ],
  ...overrides,
});

/** Routing as a config file states it, checked as `dh apply` checks it. */
export const routing = (
  definition: {
    readonly destinations: Record<
      string,
      {
        readonly url: string;
        readonly timeoutSeconds?: number;
        readonly retries?: number;
        readonly via?: "listen";
      }
    >;
    readonly connections: ReadonlyArray<{
      readonly source: string;
      readonly destination: string;
    }>;
    /** What is said of each source, as a config file writes it. */
    readonly sources?: Record<string, { readonly verify?: unknown }>;
  } = {
    destinations: {
      billing: { url: "https://api.acme.test/hooks" },
      audit: {
        url: "https://audit.acme.test/in",
        timeoutSeconds: 5,
        retries: 3,
      },
    },
    connections: [
      { source: "stripe", destination: "billing" },
      { source: "stripe", destination: "audit" },
      { source: "github", destination: "billing" },
    ],
  },
  /** What was added one at a time since it was last applied whole. */
  added: {
    readonly destinations: ReadonlyArray<string>;
    readonly connections: ReadonlyArray<{
      readonly source: string;
      readonly destination: string;
    }>;
  } = { destinations: [], connections: [] },
): AppliedRouting =>
  new AppliedRouting({
    version: 4,
    appliedAt: DateTime.makeUnsafe("2026-11-27T11:48:00Z"),
    definition: Schema.decodeUnknownSync(RoutingDefinition)(definition),
    added: Schema.decodeUnknownSync(Added)(added),
  });

/** A workspace, as the API sends one. */
export const workspace = (id = "ws_1", name = "Acme"): Workspace =>
  Schema.decodeUnknownSync(Schema.toCodecJson(Workspace))({ id, name });

/** An environment of a workspace, as the API sends one. */
export const environment = (
  overrides: {
    readonly id?: string;
    readonly workspaceId?: string;
    readonly slug?: string;
    readonly name?: string;
    /** When an operator suspended it, as ISO text. */
    readonly suspendedAt?: string | null;
    /** The machine it was last listened to from, with ISO text. */
    readonly machine?: {
      readonly name: string;
      readonly connectedAt: string;
    } | null;
    /** The member whose local environment it is. */
    readonly localTo?: string | null;
  } = {},
): Environment =>
  Schema.decodeUnknownSync(Schema.toCodecJson(Environment))({
    id: environmentId,
    workspaceId: "ws_1",
    slug: "p561ts4k0erc",
    name: "production",
    createdAt: "2026-11-03T09:00:00.000Z",
    ...overrides,
  });

/**
 * Who is listening to an environment, as the API answers: nobody, or
 * `machine`, online or not, connected at `connectedAt` (ISO text).
 */
export const presence = (
  listening: {
    readonly machine: string;
    readonly online: boolean;
    readonly connectedAt?: string;
  } | null,
): Presence =>
  Schema.decodeUnknownSync(Schema.toCodecJson(Presence))({
    listening:
      listening === null
        ? null
        : {
            listener: "lsn_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
            machine: listening.machine,
            principal: { _tag: "Anyone" },
            connectedAt: listening.connectedAt ?? "2026-11-27T09:00:00.000Z",
            heardAt: "2026-11-27T11:59:50.000Z",
            online: listening.online,
          },
  });

export const person = {
  id: "user_1",
  name: "Mara Lind",
  email: "mara@acme.test",
};

export const signedIn: Viewer = Viewer.SignedIn({ person });

/**
 * A source as the sources' overview answers it: one routing names, that
 * does not verify and has nothing counted, unless told otherwise. A
 * `verify` of a preset's name is read as the registry reads it.
 */
export const source = (
  name: string,
  overrides: {
    readonly verify?: string | null;
    readonly mode?: "enforce" | "report";
    readonly secret?: SourceOverview["secret"];
    readonly counts?: Partial<SourceOverview["counts"]>;
    readonly heldNow?: SourceOverview["heldNow"];
    readonly lastFailure?: SourceOverview["lastFailure"];
    readonly destinations?: ReadonlyArray<string>;
    readonly inRouting?: boolean;
  } = {},
): SourceOverview =>
  new SourceOverview({
    name,
    inRouting: overrides.inRouting ?? true,
    destinations: overrides.destinations ?? ["billing"],
    verify:
      overrides.verify === undefined || overrides.verify === null
        ? null
        : verifyOf(
            Presets.resolve(
              overrides.mode === undefined
                ? (overrides.verify as Presets.PresetName)
                : ({
                    as: overrides.verify,
                    mode: overrides.mode,
                  } as Presets.Verify),
            ),
          ),
    secret: overrides.secret ?? null,
    counts: {
      received: 0,
      verified: 0,
      failed: 0,
      held: 0,
      unchecked: 0,
      ...overrides.counts,
    },
    lastFailure: overrides.lastFailure ?? null,
    heldNow: overrides.heldNow ?? { count: 0, more: false },
  });

/** A secret's state, set an hour before `now`, ending `lastFour`. */
export const sourceSecret = (
  lastFour = "9f2c",
  previous: SourceOverview["secret"] extends infer S
    ? S extends { readonly previous: infer P }
      ? P
      : never
    : never = [],
): NonNullable<SourceOverview["secret"]> => ({
  lastFour,
  setAt: DateTime.makeUnsafe("2026-11-27T11:00:00Z"),
  setBy: "mara@acme.test",
  previous,
});

/** The sources' overview of a day, of `sources`. */
export const sources = (
  ...listed: ReadonlyArray<SourceOverview>
): SourcesOverview =>
  new SourcesOverview({
    from: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
    until: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
    sources: listed,
  });

/** Issue `index`: a 503 to billing, open, two attempts of one delivery. */
export const issue = (index: number, overrides: Partial<Issue> = {}): Issue =>
  new Issue({
    id: IssueId.make(`iss_${ulid(index)}`),
    environmentId,
    destination: "billing",
    kind: "503",
    state: "open",
    firstSeenAt: DateTime.makeUnsafe("2026-11-27T11:50:00Z"),
    lastSeenAt: DateTime.makeUnsafe("2026-11-27T11:58:00Z"),
    attemptsFailed: 2,
    deliveriesAffected: 1,
    last: {
      deliveryId: deliveryId(index),
      requestId: requestId(index),
      attemptId: AttemptId.make(`att_${ulid(index)}`),
      failure: { _tag: "Responded", status: 503 },
    },
    acknowledged: null,
    resolved: null,
    ...overrides,
  });

/** A page of issues: these, all live unless resolved, and no more. */
export const issues = (...items: ReadonlyArray<Issue>): IssuePage => {
  const live = items.filter((each) => each.isLive).length;
  return { items, next: null, live: { count: live, more: false } };
};

/** No issues at all. */
export const noIssues: IssuePage = issues();

/**
 * The Overview's read of the newest request, whatever the window: one
 * received at 11:59:19, a minute before `now`, or none ever.
 */
export const receivedBefore = { items: [request(1)], next: null };
export const neverReceived = { items: [], next: null };

/** Who an environment's alerts go to: nobody, unless given. */
export const alertsView = (
  overrides: Partial<ConstructorParameters<typeof AlertsView>[0]> = {},
) =>
  new AlertsView({
    mail: false,
    mailOffered: "yes",
    webhook: null,
    ...overrides,
  });

/** Nobody is alerted. */
export const noAlerts = alertsView();

/** A deployment that holds nobody to a plan. */
export const billingOff = new BillingOff({ billing: false });

/**
 * A Free workspace's usage in December 2026, as the API answers it:
 * 8,512 of 10,000 used across two environments, unless told otherwise.
 * The state is the caller's to say, as the API works it out.
 */
export const planUsage = (
  overrides: {
    readonly used?: number;
    readonly state?: PlanUsage["state"];
    readonly plan?: "free" | "pro" | "scale";
    readonly environments?: ReadonlyArray<{
      readonly name: string;
      readonly used: number;
    }>;
  } = {},
): PlanUsage => {
  const state = overrides.state ?? "ok";
  const free = (overrides.plan ?? "free") === "free";
  return Schema.decodeUnknownSync(Schema.toCodecJson(PlanUsage))({
    billing: true,
    plan: {
      name: overrides.plan ?? "free",
      allowance: free ? 10_000 : 250_000,
      historyDays: free ? 3 : 30,
      environments: free ? 2 : null,
      members: free ? 3 : null,
      maxRetries: free ? 9 : 20,
      price: free
        ? { monthlyCents: 0, overageCentsPer100k: null }
        : { monthlyCents: 2900, overageCentsPer100k: 800 },
    },
    period: {
      start: "2026-12-01T00:00:00.000Z",
      end: "2027-01-01T00:00:00.000Z",
    },
    used: overrides.used ?? 8512,
    state,
    refusedUntil: state === "refused" ? "2027-01-01T00:00:00.000Z" : null,
    environments: (
      overrides.environments ?? [
        { name: "production", used: 8000 },
        { name: "staging", used: 512 },
      ]
    ).map((each, index) => ({
      id: `env_01JDK3V8Q2Z5X7W9B4N6M0R1${String(index).padStart(2, "0")}`,
      name: each.name,
      slug: `k3v8q2x9ab${String(index).padStart(2, "0")}`,
      used: each.used,
    })),
  });
};

/** One destination a replay would go to, as the environment says it. */
export interface PlannedTarget {
  readonly destination: string;
  readonly via?: "dispatch" | "listen";
  readonly origin?: string;
  /** Its delivery last went to another address than routing's now. */
  readonly addressChanged?: boolean;
  /** The delivery the request has there already; absent: none. */
  readonly delivery?: {
    readonly id: DeliveryId;
    readonly status: "pending" | "delivered" | "failed" | "cancelled";
    readonly attemptCount: number;
    /** Who sends it; absent: the target's sender. */
    readonly via?: "dispatch" | "listen";
    readonly nextAttemptAt?: DateTime.Utc;
  };
}

/**
 * What replaying a request would do now (`GET .../replay`): where it
 * goes, at routing version 3 unless said, and whether it is refused.
 */
export const replayPlan = (
  targets: ReadonlyArray<PlannedTarget> = [],
  options: {
    readonly refusal?: ReplayRefusal | null;
    readonly routingVersion?: number;
  } = {},
) =>
  new ReplayPlan({
    routingVersion: options.routingVersion ?? 3,
    refusal: options.refusal ?? null,
    targets: targets.map(
      (target) =>
        new ReplayTarget({
          destination: target.destination,
          via: target.via ?? "dispatch",
          origin: target.origin ?? `https://${target.destination}.example.com`,
          addressChanged: target.addressChanged ?? false,
          delivery:
            target.delivery === undefined
              ? null
              : {
                  id: target.delivery.id,
                  status: target.delivery.status,
                  attemptCount: target.delivery.attemptCount,
                  via: target.delivery.via ?? target.via ?? "dispatch",
                  nextAttemptAt: target.delivery.nextAttemptAt ?? null,
                },
        }),
    ),
  });

/**
 * What replaying one delivery would do now (`GET .../deliveries/:id/replay`):
 * at routing version 3 unless said, sent directly to its destination's
 * example origin, not refused.
 */
export const deliveryReplayPlan = (
  delivery: {
    readonly id: DeliveryId;
    readonly destination: string;
    readonly status: "pending" | "delivered" | "failed" | "cancelled";
    readonly attemptCount: number;
  },
  options: {
    readonly refusal?: ReplayRefusal | null;
    readonly routingVersion?: number;
    readonly via?: "dispatch" | "listen";
    readonly origin?: string;
    readonly addressChanged?: boolean;
  } = {},
) =>
  new DeliveryReplayPlan({
    routingVersion: options.routingVersion ?? 3,
    refusal: options.refusal ?? null,
    destination: delivery.destination,
    via: options.via ?? "dispatch",
    origin: options.origin ?? `https://${delivery.destination}.example.com`,
    addressChanged: options.addressChanged ?? false,
    delivery: {
      id: delivery.id,
      status: delivery.status,
      attemptCount: delivery.attemptCount,
      nextAttemptAt: null,
    },
  });
