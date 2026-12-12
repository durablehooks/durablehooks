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
import { afterAttempt } from "../src/DeliveryResult.ts";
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
    readyAt: at,
    attemptCount: settled ? 1 : 0,
    retries: 0,
    lastOutcome: null,
    lastDurationMillis: null,
    responseStatus: null,
    dueAt: settled ? null : at,
    claimedUntil: null,
    ...overrides,
  });
};

/** A delivery as one attempt left it, as `dh tail` has it from the row. */
const attempted = (
  overrides: Partial<DeliveryFormat.Attempted> &
    Pick<DeliveryFormat.Attempted, "status">,
): DeliveryFormat.Attempted => ({
  id: deliveryId,
  requestId: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  destination: "app",
  url: "http://localhost:3000/hooks",
  responseStatus: null,
  attemptCount: 1,
  nextAttemptAt: null,
  at,
  ...overrides,
});

const attempt = (outcome: Attempt["outcome"]) =>
  new Attempt({
    id: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    deliveryId,
    number: 1,
    url: "http://localhost:3000/hooks",
    startedAt: at,
    durationMillis: 42,
    outcome,
  });

test("replay cancelled before dispatch does not report the previous 200", () => {
  const cancelled = delivery({
    status: "cancelled",
    attemptCount: 1,
    responseStatus: 200,
    lastOutcome: "Responded",
    lastDurationMillis: 50,
  });
  expect(afterAttempt(cancelled, 1)).toMatchObject({
    scope: "delivery",
    claimAttribution: "unavailable",
    status: "cancelled",
    responseStatus: null,
    durationMs: null,
    outcome: null,
  });
  expect(afterAttempt(cancelled, 0)).toMatchObject({
    scope: "delivery",
    claimAttribution: "unavailable",
    responseStatus: 200,
  });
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
        attempted({
          status: "failed",
          responseStatus: 500,
          attemptCount: 3,
          at: DateTime.makeUnsafe("2026-11-26T12:00:01Z"),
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

  test("a delivery waiting for a retry says so, and when its next attempt is", () => {
    const next = DateTime.makeUnsafe("2026-11-26T12:00:31Z");
    const waiting = delivery({
      attemptCount: 1,
      retries: 1,
      responseStatus: 503,
      readyAt: next,
      dueAt: next,
    });
    expect(DeliveryFormat.summaryLine(waiting)).toBe(
      "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  pending    503  app (http://localhost:3000/hooks)  retrying, next at 2026-11-26T12:00:31.000Z",
    );
    const text = DeliveryFormat.detail(
      new DeliveryDetail({
        delivery: waiting,
        attempts: [
          attempt(
            new Responded({
              status: 503,
              contentType: null,
              bodyExcerpt: new Uint8Array(),
            }),
          ),
        ],
      }),
    );
    expect(text.split("\n").at(-1)).toBe(
      "attempt 2  2026-11-26T12:00:31.000Z  next (retry)",
    );
  });

  test("a replayed delivery owed its next attempt says so under its attempts", () => {
    const text = DeliveryFormat.detail(
      new DeliveryDetail({
        delivery: delivery({ attemptCount: 1, retries: 0 }),
        attempts: [attempt(new Unreachable({ reason: "refused" }))],
      }),
    );
    expect(
      DeliveryFormat.summaryLine(delivery({ attemptCount: 1 })),
    ).not.toContain("retrying");
    expect(text.split("\n").at(-1)).toBe("attempt 2  next (replayed)");
  });

  test("a failed delivery says how many attempts it had", () => {
    expect(
      DeliveryFormat.summaryLine(
        delivery({ status: "failed", attemptCount: 10, responseStatus: 500 }),
      ),
    ).toEndWith("app (http://localhost:3000/hooks)  after 10 attempts");
    expect(
      DeliveryFormat.summaryLine(
        delivery({ status: "failed", attemptCount: 1 }),
      ),
    ).toEndWith("  after 1 attempt");
  });

  test("an attempt sent before its destination's URL changed says where it went", () => {
    const text = DeliveryFormat.detail(
      new DeliveryDetail({
        delivery: delivery({ status: "failed" }),
        attempts: [
          new Attempt({
            ...attempt(new Unreachable({ reason: "refused" })),
            url: "http://localhost:4000/old",
          }),
        ],
      }),
    );
    expect(text).toContain(
      "unreachable: refused  sent to http://localhost:4000/old",
    );
    // One that went where the delivery goes now does not repeat it.
    expect(
      DeliveryFormat.detail(
        new DeliveryDetail({
          delivery: delivery({ status: "failed" }),
          attempts: [attempt(new Unreachable({ reason: "refused" }))],
        }),
      ),
    ).not.toContain("sent to");
  });

  test("a retry line says when the attempt was made, the outcome, and when the next is", () => {
    expect(
      DeliveryFormat.retryLine(
        attempted({
          status: "pending",
          attemptCount: 2,
          responseStatus: 503,
          nextAttemptAt: DateTime.makeUnsafe("2026-11-26T12:02:00Z"),
          at: DateTime.makeUnsafe("2026-11-26T12:00:05Z"),
        }),
      ),
    ).toBe(
      "2026-11-26T12:00:05.000Z  <--  dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  retrying   503  app (http://localhost:3000/hooks)  for req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  attempt 2 failed, next at 2026-11-26T12:02:00.000Z",
    );
  });

  test("a delivery with no attempt yet says so", () => {
    expect(
      DeliveryFormat.detail(
        new DeliveryDetail({ delivery: delivery(), attempts: [] }),
      ),
    ).toContain("No attempts yet");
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
      "Routing v3, applied 2026-11-26T12:00:00.000Z",
      "",
      "/in/env_X/stripe",
      "  -> app (http://localhost:3000/hooks)",
    ]);
    expect(DeliveryFormat.routing(AppliedRouting.none, "/in/env_X")).toContain(
      "No routing applied",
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
          crm: { url: "https://crm.example.com/in", retries: 0 },
          ledger: { url: "https://ledger.example.com/in", retries: 12 },
        },
        connections: [
          { source: "stripe", destination: "app" },
          { source: "stripe", destination: "audit" },
          { source: "stripe", destination: "crm" },
          { source: "stripe", destination: "ledger" },
        ],
      }),
    });

    expect(DeliveryFormat.routing(applied, "/in/env_X").split("\n")).toEqual([
      "Routing v1, applied 2026-11-26T12:00:00.000Z",
      "",
      "/in/env_X/stripe",
      "  -> app (http://localhost:3000/hooks, timeout 5s)",
      "",
      "/in/env_X/stripe",
      "  -> audit (https://audit.example.com/in)",
      "",
      "/in/env_X/stripe",
      "  -> crm (https://crm.example.com/in, no retries)",
      "",
      "/in/env_X/stripe",
      "  -> ledger (https://ledger.example.com/in, 12 retries)",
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
      "Routing v2, applied 2026-11-26T12:00:00.000Z",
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
      "No attempts yet: waiting for dh listen (fails at 2026-11-26T13:00:00.000Z)",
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

  test("ends with whether the webhook was verified, when it was checked", () => {
    expect(
      DeliveryFormat.sentLine({
        ...sent,
        status: "delivered",
        outcome: new Responded({
          status: 200,
          contentType: null,
          bodyExcerpt: new Uint8Array(),
        }),
        verified: "verified",
      }),
    ).toBe(
      "dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  delivered     12ms  http://localhost:3000/webhooks  200  -  verified",
    );
  });
});
