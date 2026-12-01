/** Values the control plane's tests share: an operator, a time, some rows. */
import {
  OperatorActiveCounts,
  OperatorActivity,
  OperatorDeadLetter,
  OperatorDeadLetters,
  OperatorDelivery,
  OperatorDirectorySizes,
  OperatorEnvironment,
  OperatorEnvironmentUsage,
  OperatorPresence,
  OperatorSource,
  OperatorSources,
  OperatorStorage,
  OperatorStorageEntry,
  OperatorStorageReading,
  OperatorUsageOverview,
  OperatorUsageStep,
  OperatorWorkspaceEnvironmentUsage,
  OperatorWorkspaceUsage,
  OperatorWorkspaceUsageDetail,
  OperatorWorkspacesUsage,
} from "@durablehooks/api/AdminApi";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  EnvironmentRecord,
  WorkspaceDetail,
} from "@durablehooks/tenancy/application/TenantDirectory";
import { AllowedAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { EnvironmentEntry } from "@durablehooks/tenancy/domain/EnvironmentEntry";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import {
  ActionName,
  OperatorAction,
  OperatorActionId,
} from "@durablehooks/tenancy/domain/OperatorAction";
import {
  Person,
  PersonDetail,
  PersonSession,
  PersonWorkspace,
} from "@durablehooks/tenancy/domain/Person";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceMemberEntry } from "@durablehooks/tenancy/domain/WorkspaceMemberEntry";
import { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { Locator } from "@effect/ui/testing";
import { DateTime } from "effect";

export const now = DateTime.makeUnsafe("2026-11-27T12:00:00Z");

export const operator = new Operator({
  userId: UserId.make("usr_operator"),
  email: "operator@example.test",
});

const ulid = (index: number): string =>
  `01M8E3EC4TV8ZV9Y0EM9DK42${String(index).padStart(2, "0")}`;

export const actionId = (index: number) =>
  OperatorActionId.make(`opa_${ulid(index)}`);

export const entry = (
  index: number,
  overrides: Partial<ConstructorParameters<typeof OperatorAction>[0]> = {},
): OperatorAction =>
  new OperatorAction({
    id: actionId(index),
    at: DateTime.makeUnsafe("2026-11-27T11:57:00Z"),
    operatorUserId: operator.userId,
    operatorEmail: operator.email,
    action: ActionName.make("operator.sign-in"),
    target: null,
    reason: null,
    outcome: "succeeded",
    endedAt: DateTime.makeUnsafe("2026-11-27T11:57:01Z"),
    ...overrides,
  });

export const configured = new AllowedAddress({
  email: "founder@example.test",
  configured: true,
  added: null,
});

export const added = new AllowedAddress({
  email: "mara@example.test",
  configured: false,
  added: { at: DateTime.makeUnsafe("2026-11-27T10:00:00Z"), by: operator },
});

/** On the deployment's list, and added by an operator as well. */
export const both = new AllowedAddress({
  email: "both@example.test",
  configured: true,
  added: { at: DateTime.makeUnsafe("2026-11-26T12:00:00Z"), by: operator },
});

export const workspaceId = WorkspaceId.make("wsp_acme");

export const workspace = new WorkspaceSummary({
  id: workspaceId,
  name: "Acme",
  createdAt: DateTime.makeUnsafe("2026-11-20T09:00:00Z"),
  memberCount: 2,
  environmentCount: 2,
});

export const environmentId = EnvironmentId.make(
  "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
);

export const slug = EnvironmentSlug.make("k3v8q2x9m4ab");

export const environment = (
  overrides: Partial<ConstructorParameters<typeof EnvironmentEntry>[0]> = {},
): EnvironmentEntry =>
  new EnvironmentEntry({
    id: environmentId,
    workspaceId,
    slug,
    name: "production",
    createdAt: DateTime.makeUnsafe("2026-11-20T09:00:00Z"),
    suspendedAt: null,
    ...overrides,
  });

export const tenant = new WorkspaceMemberEntry({
  userId: UserId.make("usr_mara"),
  email: "mara@example.test",
  role: "owner",
  disabledAt: null,
  lastActiveAt: DateTime.makeUnsafe("2026-11-27T08:00:00Z"),
});

export const workspaceDetail = new WorkspaceDetail({
  workspace,
  members: [
    tenant,
    new WorkspaceMemberEntry({
      userId: UserId.make("usr_jo"),
      email: "jo@example.test",
      role: "member",
      disabledAt: DateTime.makeUnsafe("2026-11-26T09:00:00Z"),
      lastActiveAt: null,
    }),
  ],
  environments: [
    environment(),
    environment({
      id: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
      slug: EnvironmentSlug.make("p7w2c9z1n5qe"),
      name: "staging",
      suspendedAt: DateTime.makeUnsafe("2026-11-27T10:00:00Z"),
    }),
  ],
});

export const keyId = ApiKeyId.make("key_01M8E3EC4TV8ZV9Y0EM9DK4201");

export const key = new ApiKey({
  id: keyId,
  environmentId,
  name: "ci",
  hint: "dh_Ab3dE9",
  createdAt: DateTime.makeUnsafe("2026-11-21T09:00:00Z"),
  lastUsedAt: DateTime.makeUnsafe("2026-11-27T11:30:00Z"),
  revokedAt: null,
});

export const revokedKey = new ApiKey({
  id: ApiKeyId.make("key_01M8E3EC4TV8ZV9Y0EM9DK4202"),
  environmentId,
  name: "old laptop",
  hint: "dh_Zx81Qp",
  createdAt: DateTime.makeUnsafe("2026-11-10T09:00:00Z"),
  lastUsedAt: null,
  revokedAt: DateTime.makeUnsafe("2026-11-12T09:00:00Z"),
});

const ulidOf = (index: number): string =>
  `01M8E3EC4TV8ZV9Y0EM9DK42${String(index).padStart(2, "0")}`;

export const operatorDelivery = (
  index: number,
  overrides: Partial<ConstructorParameters<typeof OperatorDelivery>[0]> = {},
): OperatorDelivery =>
  new OperatorDelivery({
    id: DeliveryId.make(`dlv_${ulidOf(index)}`),
    requestId: RequestId.make(`req_${ulidOf(index)}`),
    source: "stripe",
    destinationHost: "api.acme.test",
    via: "dispatch",
    status: "delivered",
    createdAt: DateTime.makeUnsafe("2026-11-27T11:54:00Z"),
    completedAt: DateTime.makeUnsafe("2026-11-27T11:54:01Z"),
    readyAt: DateTime.makeUnsafe("2026-11-27T11:54:00Z"),
    attemptCount: 1,
    lastOutcome: "Responded",
    lastDurationMillis: 61,
    responseStatus: 200,
    ...overrides,
  });

export const operatorEnvironment = (
  overrides: Partial<ConstructorParameters<typeof OperatorEnvironment>[0]> = {},
): OperatorEnvironment =>
  new OperatorEnvironment({
    suspended: false,
    suspendedAt: null,
    record: new EnvironmentRecord({
      environment: environment(),
      workspace,
      keys: [key, revokedKey],
    }),
    activity: new OperatorActivity({
      window: "24h",
      from: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
      until: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
      stepMillis: 3_600_000,
      received: 1204,
      receivedBefore: 1100,
      delivered: 1190,
      failed: 12,
      retried: 0,
      pending: 2,
      responseMillis: { median: 61, p95: 412 },
      sources: [
        {
          source: "stripe",
          received: 1000,
          delivered: 990,
          failed: 10,
          retried: 0,
        },
        {
          source: "github",
          received: 204,
          delivered: 200,
          failed: 2,
          retried: 0,
        },
      ],
      steps: [
        {
          at: DateTime.makeUnsafe("2026-11-27T10:00:00Z"),
          delivered: 600,
          failed: 2,
          retried: 0,
        },
        {
          at: DateTime.makeUnsafe("2026-11-27T11:00:00Z"),
          delivered: 590,
          failed: 10,
          retried: 0,
        },
      ],
      destinations: [
        {
          host: "hooks.acme.test:8443",
          delivered: 1000,
          failed: 12,
          retried: 0,
        },
        { host: null, delivered: 190, failed: 0, retried: 0 },
      ],
    }),
    presence: new OperatorPresence({
      listening: true,
      online: true,
      connectedAt: DateTime.makeUnsafe("2026-11-27T10:00:00Z"),
      heardAt: DateTime.makeUnsafe("2026-11-27T11:59:50Z"),
    }),
    ...overrides,
  });

/** A source that verifies as Stripe, with its secret, and nothing held. */
export const operatorSource = (
  overrides: Partial<ConstructorParameters<typeof OperatorSource>[0]> = {},
) =>
  new OperatorSource({
    name: "stripe",
    inRouting: true,
    verify: {
      scheme: "stripe",
      title: "Stripe",
      pattern: "hmac",
      mode: "enforce",
    },
    secretSet: true,
    counts: { received: 120, verified: 118, failed: 2, held: 2 },
    heldNow: { count: 0, more: false },
    ...overrides,
  });

/** An environment's sources, over the day before `now`. */
export const operatorSources = (
  sources: ReadonlyArray<OperatorSource>,
  unlisted = 0,
) =>
  new OperatorSources({
    from: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
    until: now,
    sources,
    unlisted,
  });

/** A page of an environment's deliveries: one failed, one delivered. */
export const deliveryPage = {
  items: [
    operatorDelivery(2, {
      status: "failed",
      source: "github",
      destinationHost: "hooks.acme.test:8443",
      via: "listen",
      attemptCount: 3,
      responseStatus: 500,
      lastDurationMillis: 212,
    }),
    operatorDelivery(1),
  ],
  next: null,
};

export const person = (
  overrides: Partial<ConstructorParameters<typeof Person>[0]> = {},
): Person =>
  new Person({
    id: tenant.userId,
    name: "Mara Lind",
    email: tenant.email,
    createdAt: DateTime.makeUnsafe("2026-11-20T09:00:00Z"),
    workspaceCount: 1,
    disabledAt: null,
    lastActiveAt: DateTime.makeUnsafe("2026-11-27T08:00:00Z"),
    ...overrides,
  });

export const personDetail = (
  overrides: Partial<ConstructorParameters<typeof Person>[0]> = {},
): PersonDetail =>
  new PersonDetail({
    person: person(overrides),
    workspaces: [
      new PersonWorkspace({
        workspaceId,
        name: "Acme",
        role: "owner",
        environments: [environment()],
      }),
    ],
    sessions: [
      new PersonSession({
        createdAt: DateTime.makeUnsafe("2026-11-27T08:00:00Z"),
        expiresAt: DateTime.makeUnsafe("2026-12-04T08:00:00Z"),
        userAgent: "Mozilla/5.0 (Macintosh) Firefox/140.0",
      }),
      new PersonSession({
        createdAt: DateTime.makeUnsafe("2026-11-25T08:00:00Z"),
        expiresAt: DateTime.makeUnsafe("2026-12-02T08:00:00Z"),
        userAgent: null,
      }),
    ],
  });

/** Counts by meter, as the ledger answers them: zeros left out. */
export type MeterCounts = { readonly [name: string]: number };

/** A day's worth of hourly steps ending with the hour `now` is in. */
export const hourlySeries = (
  each: (index: number) => MeterCounts = () => ({}),
): ReadonlyArray<OperatorUsageStep> =>
  Array.from(
    { length: 24 },
    (_, index) =>
      new OperatorUsageStep({
        start: DateTime.makeUnsafe(
          Date.UTC(2026, 10, 26, 13) + index * 3_600_000,
        ),
        meters: each(index),
      }),
  );

/** `days` daily steps ending with the day `now` is in. */
export const dailySeries = (
  days: number,
  each: (index: number) => MeterCounts = () => ({}),
): ReadonlyArray<OperatorUsageStep> =>
  Array.from(
    { length: days },
    (_, index) =>
      new OperatorUsageStep({
        start: DateTime.makeUnsafe(
          Date.UTC(2026, 10, 27) - (days - 1 - index) * 86_400_000,
        ),
        meters: each(index),
      }),
  );

const hourWindow = {
  window: "24h" as const,
  grain: "hour" as const,
  from: DateTime.makeUnsafe("2026-11-26T13:00:00Z"),
  until: DateTime.makeUnsafe("2026-11-27T13:00:00Z"),
};

export const weekWindow = {
  window: "7d" as const,
  grain: "day" as const,
  from: DateTime.makeUnsafe("2026-11-21T00:00:00Z"),
  until: DateTime.makeUnsafe("2026-11-28T00:00:00Z"),
};

export const monthWindow = {
  window: "30d" as const,
  grain: "day" as const,
  from: DateTime.makeUnsafe("2026-10-29T00:00:00Z"),
  until: DateTime.makeUnsafe("2026-11-28T00:00:00Z"),
};

export const globexId = WorkspaceId.make("wsp_globex");
export const deletedWorkspaceId = WorkspaceId.make("wsp_gone");

export const workspaceUsage = (
  overrides: Partial<
    ConstructorParameters<typeof OperatorWorkspaceUsage>[0]
  > = {},
): OperatorWorkspaceUsage =>
  new OperatorWorkspaceUsage({
    workspaceId,
    name: "Acme",
    meters: { requests: 1204, delivered: 1190, failed: 12, attempts: 1230 },
    activeEnvironments: 2,
    ...overrides,
  });

/** Globex, busy and failing; a deleted workspace; and no workspace. */
export const otherUsage = {
  globex: workspaceUsage({
    workspaceId: globexId,
    name: "Globex",
    meters: { requests: 300, delivered: 200, failed: 100, attempts: 500 },
    activeEnvironments: 1,
  }),
  deleted: workspaceUsage({
    workspaceId: deletedWorkspaceId,
    name: null,
    meters: { requests: 40, delivered: 40 },
    activeEnvironments: 1,
  }),
  none: workspaceUsage({
    workspaceId: null,
    name: null,
    meters: { requests: 7, delivered: 7 },
    activeEnvironments: 3,
  }),
};

export const workspacesUsage = (
  workspaces: ReadonlyArray<OperatorWorkspaceUsage>,
): OperatorWorkspacesUsage =>
  new OperatorWorkspacesUsage({ ...weekWindow, workspaces });

export const deletedEnvironmentId = EnvironmentId.make(
  "env_01JDK3V8Q2Z5X7W9B4N6M0R1TZ",
);

export const storageEntry = (
  overrides: Partial<
    ConstructorParameters<typeof OperatorStorageEntry>[0]
  > = {},
): OperatorStorageEntry =>
  new OperatorStorageEntry({
    environmentId,
    workspaceId,
    name: "production",
    slug,
    workspaceName: "Acme",
    bytes: 8_600_000_000,
    readAt: DateTime.makeUnsafe("2026-11-27T11:55:00Z"),
    ...overrides,
  });

export const deadLetter = new OperatorDeadLetter({
  id: "dlq_1",
  at: DateTime.makeUnsafe("2026-11-27T09:00:00Z"),
  environmentId,
  reason: "The ledger refused the batch: no such table usage_hourly",
});

export const usageOverview = (
  overrides: Partial<
    ConstructorParameters<typeof OperatorUsageOverview>[0]
  > = {},
): OperatorUsageOverview =>
  new OperatorUsageOverview({
    ...hourWindow,
    totals: {
      requests: 1551,
      request_bytes: 812_000,
      delivered: 1437,
      failed: 112,
      attempts: 1700,
      relay_attempts: 30,
    },
    previousTotals: {
      requests: 1200,
      delivered: 1180,
      failed: 112,
      attempts: 1300,
    },
    series: hourlySeries((index) =>
      index % 3 === 0 ? { delivered: 60, failed: index === 21 ? 40 : 0 } : {},
    ),
    active: new OperatorActiveCounts({ environments: 4, workspaces: 2 }),
    directory: new OperatorDirectorySizes({
      workspaces: 12,
      workspacesCreated: 1,
      people: 30,
      peopleCreated: 2,
      environments: 21,
      suspendedEnvironments: 1,
    }),
    busiest: [
      workspaceUsage(),
      otherUsage.globex,
      otherUsage.deleted,
      otherUsage.none,
    ],
    failing: [otherUsage.globex, workspaceUsage()],
    storage: new OperatorStorage({
      limitBytes: 10_000_000_000,
      largest: [
        storageEntry(),
        storageEntry({
          environmentId: deletedEnvironmentId,
          name: null,
          slug: null,
          workspaceName: "Acme",
          bytes: 48_200_000,
        }),
      ],
    }),
    deadLetters: new OperatorDeadLetters({ total: 0, recent: [] }),
    ...overrides,
  });

export const environmentUsage = (
  overrides: Partial<
    ConstructorParameters<typeof OperatorEnvironmentUsage>[0]
  > = {},
): OperatorEnvironmentUsage =>
  new OperatorEnvironmentUsage({
    environmentId,
    workspaceId,
    ...monthWindow,
    totals: { requests: 9000, delivered: 8900, failed: 60, attempts: 9100 },
    previousTotals: {
      requests: 6000,
      delivered: 5990,
      failed: 10,
      attempts: 6020,
    },
    series: dailySeries(30, (index) => ({
      delivered: 200 + index,
      failed: index === 29 ? 60 : 0,
    })),
    storage: new OperatorStorageReading({
      bytes: 48_200_000,
      readAt: DateTime.makeUnsafe("2026-11-27T11:55:00Z"),
    }),
    lastReportAt: DateTime.makeUnsafe("2026-11-27T11:55:00Z"),
    finalReportAt: null,
    ...overrides,
  });

export const workspaceEnvironmentUsage = (
  overrides: Partial<
    ConstructorParameters<typeof OperatorWorkspaceEnvironmentUsage>[0]
  > = {},
): OperatorWorkspaceEnvironmentUsage =>
  new OperatorWorkspaceEnvironmentUsage({
    environmentId,
    name: "production",
    slug,
    meters: { requests: 1000, delivered: 990, failed: 10 },
    storage: new OperatorStorageReading({
      bytes: 48_200_000,
      readAt: DateTime.makeUnsafe("2026-11-27T11:55:00Z"),
    }),
    lastReportAt: DateTime.makeUnsafe("2026-11-27T11:55:00Z"),
    finalReportAt: null,
    ...overrides,
  });

/** Acme's week: production busy, staging quiet, and one environment deleted. */
export const workspaceUsageDetail = (
  overrides: Partial<
    ConstructorParameters<typeof OperatorWorkspaceUsageDetail>[0]
  > = {},
): OperatorWorkspaceUsageDetail =>
  new OperatorWorkspaceUsageDetail({
    workspaceId,
    name: "Acme",
    ...weekWindow,
    totals: { requests: 1040, delivered: 1030, failed: 10, attempts: 1050 },
    previousTotals: {},
    series: dailySeries(7, (index) => ({
      delivered: 140 + index,
      failed: index === 6 ? 10 : 0,
    })),
    environments: [
      workspaceEnvironmentUsage(),
      workspaceEnvironmentUsage({
        environmentId: deletedEnvironmentId,
        name: null,
        slug: null,
        meters: { requests: 40, delivered: 40 },
        storage: null,
        lastReportAt: DateTime.makeUnsafe("2026-11-25T08:00:00Z"),
        finalReportAt: DateTime.makeUnsafe("2026-11-25T08:00:00Z"),
      }),
    ],
    ...overrides,
  });

/** The figure (`#ui/stat`) whose label is `label`, with its value and note. */
export const figure = (label: string): Locator.Locator => ({
  description: `the figure ${JSON.stringify(label)}`,
  all: (root) =>
    Locator.attr("data-slot", "stat")
      .all(root)
      .filter((node) => Locator.textOf(node).startsWith(label)),
});

/**
 * The props a child component (a tooltip, a drop-down) was drawn with,
 * found by its key in a scene's root: what it shows only when opened.
 */
export const propsOfChild = (root: unknown, key: string): unknown => {
  const pending: Array<unknown> = [root];
  while (pending.length > 0) {
    const node = pending.pop() as {
      readonly _tag?: string;
      readonly key?: string;
      readonly props?: unknown;
      readonly children?: ReadonlyArray<unknown>;
    } | null;
    if (node === null || typeof node !== "object") continue;
    if (node._tag === "Child" && node.key === key) return node.props;
    pending.push(...(node.children ?? []));
  }
  return undefined;
};

/** How the figure labelled `label` moved, the arrow and the change. */
export const trend = (label: string): Locator.Locator =>
  Locator.inside(figure(label), Locator.attr("data-slot", "trend"));

/** The table rows whose text holds `text`. */
export const rowWith = (text: string): Locator.Locator => ({
  description: `the row with ${JSON.stringify(text)}`,
  all: (root) =>
    Locator.tag("tr")
      .all(root)
      .filter((node) => Locator.textOf(node).includes(text)),
});
