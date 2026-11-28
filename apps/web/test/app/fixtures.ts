/**
 * Values the dashboard's tests share: an environment and its workspace, a
 * person, a time, some rows.
 */
import { Activity } from "@durablehooks/delivery/application/Activity";
import { RequestListItem } from "@durablehooks/delivery/application/RequestPage";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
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
  overrides: Partial<RequestListItem> = {},
): RequestListItem =>
  new RequestListItem({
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
 * pending as a delivery is: due a look, and with no attempt yet.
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
    attemptCount: 1,
    lastOutcome: "Responded",
    lastDurationMillis: 212,
    responseStatus: 500,
    dueAt: null,
    claimedUntil: null,
    ...(overrides.status === "pending"
      ? {
          completedAt: null,
          attemptCount: 0,
          dueAt: DateTime.makeUnsafe("2026-11-27T11:54:30Z"),
        }
      : {}),
    ...overrides,
  });

export const activity = (overrides: Partial<Activity> = {}): Activity =>
  new Activity({
    window: "24h",
    from: DateTime.makeUnsafe("2026-11-26T13:00:00Z"),
    until: DateTime.makeUnsafe("2026-11-27T13:00:00Z"),
    stepMillis: 3_600_000,
    received: 12_482,
    receivedBefore: 11_547,
    delivered: 13_904,
    failed: 40,
    pending: 3,
    responseMillis: { median: 142, p95: 611 },
    steps: [
      {
        at: DateTime.makeUnsafe("2026-11-27T11:00:00Z"),
        delivered: 600,
        failed: 14,
      },
      {
        at: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
        delivered: 300,
        failed: 0,
      },
    ],
    sources: [
      { source: "stripe", received: 8214, delivered: 9000, failed: 0 },
      { source: "clerk", received: 1112, delivered: 1075, failed: 37 },
      { source: "linear", received: 3, delivered: 0, failed: 0 },
    ],
    destinations: [
      { destination: "user-sync", delivered: 1075, failed: 37 },
      { destination: "crm-import", delivered: 400, failed: 3 },
      { destination: "billing-api", delivered: 8000, failed: 0 },
    ],
    ...overrides,
  });

/** Routing as a config file states it, checked as `dh apply` checks it. */
export const routing = (
  definition: {
    readonly destinations: Record<
      string,
      { readonly url: string; readonly timeoutSeconds?: number }
    >;
    readonly connections: ReadonlyArray<{
      readonly source: string;
      readonly destination: string;
    }>;
  } = {
    destinations: {
      billing: { url: "https://api.acme.test/hooks" },
      audit: { url: "https://audit.acme.test/in", timeoutSeconds: 5 },
    },
    connections: [
      { source: "stripe", destination: "billing" },
      { source: "stripe", destination: "audit" },
      { source: "github", destination: "billing" },
    ],
  },
): AppliedRouting =>
  new AppliedRouting({
    version: 4,
    appliedAt: DateTime.makeUnsafe("2026-11-27T11:48:00Z"),
    definition: Schema.decodeUnknownSync(RoutingDefinition)(definition),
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

export const person = {
  id: "user_1",
  name: "Mara Lind",
  email: "mara@acme.test",
};

export const signedIn: Viewer = Viewer.SignedIn({ person });
