/** Values the control plane's tests share: an operator, a time, some rows. */
import {
  OperatorActivity,
  OperatorDelivery,
  OperatorEnvironment,
  OperatorPresence,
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
