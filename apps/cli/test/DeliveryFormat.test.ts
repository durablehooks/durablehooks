import { describe, expect, test } from "bun:test";
import { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import {
  Attempt,
  Responded,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Schema } from "effect";
import * as DeliveryFormat from "../src/DeliveryFormat.ts";

const at = DateTime.makeUnsafe("2026-11-26T12:00:00Z");
const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

/** A delivery, pending unless told otherwise, and settled as a delivery is. */
const delivery = (overrides: Partial<Delivery> = {}) => {
  const settled = (overrides.status ?? "pending") !== "pending";
  return new Delivery({
    id: deliveryId,
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    source: "stripe",
    destination: "app",
    url: "http://localhost:3000/hooks",
    timeoutSeconds: 30,
    status: "pending",
    createdAt: at,
    completedAt: settled ? at : null,
    attemptCount: settled ? 1 : 0,
    lastOutcome: null,
    lastDurationMillis: null,
    responseStatus: null,
    dueAt: settled ? null : at,
    claimedUntil: null,
    ...overrides,
  });
};

const attempt = (outcome: Attempt["outcome"]) =>
  new Attempt({
    id: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    deliveryId,
    number: 1,
    startedAt: at,
    durationMillis: 42,
    outcome,
  });

describe("DeliveryFormat", () => {
  test("a summary line has the identifier, time, status, response and destination", () => {
    expect(
      DeliveryFormat.summaryLine(
        delivery({ status: "delivered", responseStatus: 200 }),
      ),
    ).toBe(
      "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  delivered  200  app (http://localhost:3000/hooks)",
    );
    expect(DeliveryFormat.summaryLine(delivery())).toContain("pending    -  ");
  });

  test("an outcome line has the time it settled, an arrow out, and its request", () => {
    expect(
      DeliveryFormat.outcomeLine(
        delivery({
          status: "failed",
          responseStatus: 500,
          completedAt: DateTime.makeUnsafe("2026-11-26T12:00:01Z"),
        }),
      ),
    ).toBe(
      "2026-11-26T12:00:01.000Z  <--  dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  failed     500  app (http://localhost:3000/hooks)  for req_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    );
  });

  test("the detail shows each attempt and the start of the response", () => {
    const text = DeliveryFormat.detail(
      new DeliveryDetail({
        delivery: delivery({ status: "failed", responseStatus: 500 }),
        attempts: [
          attempt(
            new Responded({
              status: 500,
              contentType: "text/plain",
              bodyExcerpt: new TextEncoder().encode("boom"),
            }),
          ),
        ],
      }),
    );

    expect(text.split("\n").slice(1)).toEqual([
      "request  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
      "",
      "attempt 1  2026-11-26T12:00:00.000Z  42ms  500  text/plain",
      "boom",
    ]);
  });

  test("an attempt that got no answer says why", () => {
    const text = DeliveryFormat.detail(
      new DeliveryDetail({
        delivery: delivery({ status: "failed" }),
        attempts: [attempt(new Unreachable({ reason: "connection refused" }))],
      }),
    );

    expect(text).toContain("unreachable: connection refused");
  });

  test("a delivery with no attempt yet says so", () => {
    expect(
      DeliveryFormat.detail(
        new DeliveryDetail({ delivery: delivery(), attempts: [] }),
      ),
    ).toContain("No attempt yet.");
  });

  test("routing shows the path a sender posts to for each connection", () => {
    const applied = new AppliedRouting({
      version: 3,
      appliedAt: at,
      definition: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { app: { url: "http://localhost:3000/hooks" } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    });

    expect(DeliveryFormat.routing(applied, "/in/env_X").split("\n")).toEqual([
      "Routing version 3, applied 2026-11-26T12:00:00.000Z",
      "",
      "/in/env_X/stripe",
      "  -> app (http://localhost:3000/hooks)",
    ]);
    expect(DeliveryFormat.routing(AppliedRouting.none, "/in/env_X")).toContain(
      "No routing has been applied",
    );
  });

  test("routing shows a destination's own timeout, and none for the default", () => {
    const applied = new AppliedRouting({
      version: 1,
      appliedAt: at,
      definition: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: { url: "http://localhost:3000/hooks", timeoutSeconds: 5 },
          audit: { url: "https://audit.example.com/in" },
        },
        connections: [
          { source: "stripe", destination: "app" },
          { source: "stripe", destination: "audit" },
        ],
      }),
    });

    expect(DeliveryFormat.routing(applied, "/in/env_X").split("\n")).toEqual([
      "Routing version 1, applied 2026-11-26T12:00:00.000Z",
      "",
      "/in/env_X/stripe",
      "  -> app (http://localhost:3000/hooks, timeout 5s)",
      "",
      "/in/env_X/stripe",
      "  -> audit (https://audit.example.com/in)",
    ]);
  });

  test("routing marks a destination the machine running dh listen sends to", () => {
    const applied = new AppliedRouting({
      version: 2,
      appliedAt: at,
      definition: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: {
            url: "http://localhost:3000/hooks",
            timeoutSeconds: 5,
            via: "listen",
          },
          audit: { url: "https://audit.example.com/in" },
        },
        connections: [
          { source: "stripe", destination: "app" },
          { source: "stripe", destination: "audit" },
        ],
      }),
    });

    expect(DeliveryFormat.routing(applied, "/in/env_X").split("\n")).toEqual([
      "Routing version 2, applied 2026-11-26T12:00:00.000Z",
      "",
      "/in/env_X/stripe",
      "  -> app (http://localhost:3000/hooks, timeout 5s, via dh listen)",
      "",
      "/in/env_X/stripe",
      "  -> audit (https://audit.example.com/in)",
    ]);
  });

  test("a delivery waiting for a machine says so, and when it fails", () => {
    const text = DeliveryFormat.detail(
      new DeliveryDetail({
        delivery: delivery({
          via: "listen",
          dueAt: DateTime.addDuration(at, "30 seconds"),
        }),
        attempts: [],
      }),
    );

    expect(text.split("\n").at(-1)).toBe(
      "No attempt yet. Waiting for a machine running dh listen; fails at 2026-11-26T13:00:00.000Z if none takes it.",
    );
  });
});

describe("DeliveryFormat.sentLine", () => {
  const sent = {
    deliveryId,
    durationMillis: 12,
    url: "http://localhost:3000/webhooks",
  };
  test("a delivery dh listen sent: identifier, status, time, where, outcome", () => {
    expect(
      DeliveryFormat.sentLine({
        ...sent,
        status: "delivered",
        outcome: new Responded({
          status: 200,
          contentType: "text/plain",
          bodyExcerpt: new Uint8Array(),
        }),
      }),
    ).toBe(
      "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  delivered     12ms  http://localhost:3000/webhooks  200  text/plain",
    );
    expect(
      DeliveryFormat.sentLine({
        ...sent,
        durationMillis: 0,
        url: "https://audit.example.com/in",
        status: "failed",
        outcome: new Unreachable({ reason: "not this machine" }),
      }),
    ).toBe(
      "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  failed         0ms  https://audit.example.com/in  unreachable: not this machine",
    );
    expect(
      DeliveryFormat.sentLine({
        ...sent,
        durationMillis: 10001,
        status: "failed",
        outcome: new TimedOut({ afterMillis: 10000 }),
      }),
    ).toBe(
      "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  failed     10001ms  http://localhost:3000/webhooks  timed out after 10000ms",
    );
  });
});
