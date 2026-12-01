/**
 * What an operator is shown of an environment's data: only the fields the
 * admin contract lists, and of a destination only its URL's host.
 */
import { describe, expect, test } from "bun:test";
import {
  OperatorActivity,
  OperatorDelivery,
  OperatorDeliveryPage,
  OperatorPresence,
} from "@durablehooks/api/AdminApi";
import { Listening, Presence } from "@durablehooks/api/Presence";
import { Activity } from "@durablehooks/delivery/application/Activity";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { DateTime, Schema } from "effect";
import * as OperatorView from "../src/OperatorView.ts";

const marker = "marker-7f3a";
const at = DateTime.makeUnsafe(Date.UTC(2026, 10, 28, 12));

/** What an operator's view would be sent as. */
const encoded = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  value: S["Type"],
) => JSON.stringify(Schema.encodeSync(Schema.toCodecJson(schema))(value));

describe("OperatorView", () => {
  test("a URL's host is kept, with its port, and nothing else of it", () => {
    expect(
      OperatorView.hostOf(
        `https://user:${marker}@hooks.example.test:8443/services/${marker}?token=${marker}#${marker}`,
      ),
    ).toBe("hooks.example.test:8443");
    expect(OperatorView.hostOf("not a url")).toBeNull();
    expect(OperatorView.hostOf("mailto:someone@example.test")).toBeNull();
  });

  test("a delivery is shown without its URL or its destination's name", () => {
    const delivery = Delivery.create({
      id: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      source: "github",
      target: {
        destination: `chat-${marker}`,
        url: `https://chat.example.test/hooks/${marker}?key=${marker}`,
        timeoutSeconds: 30,
        via: "dispatch",
      },
      at,
    });

    const shown = OperatorView.delivery(delivery);

    expect(shown).toMatchObject({
      source: "github",
      destinationHost: "chat.example.test",
      status: "pending",
      attemptCount: 0,
    });
    // When its next attempt may be made, so a retry's wait can be shown.
    expect(DateTime.toEpochMillis(shown.readyAt)).toBe(
      DateTime.toEpochMillis(delivery.readyAt),
    );
    expect(encoded(OperatorDelivery, shown)).not.toContain(marker);
  });

  const activityWith = (
    destinations: Activity["destinations"],
    steps: Activity["steps"] = [],
  ) =>
    new Activity({
      window: "24h",
      from: at,
      until: at,
      stepMillis: 3_600_000,
      received: 3,
      receivedBefore: 1,
      delivered: 2,
      failed: 1,
      retried: 2,
      pending: 0,
      responseMillis: { median: 40, p95: 90 },
      steps,
      sources: [
        { source: "github", received: 3, delivered: 2, failed: 1, retried: 2 },
      ],
      destinations,
    });

  test("activity is shown by host, without the destinations' names", () => {
    const activity = activityWith(
      [{ destination: `chat-${marker}`, delivered: 2, failed: 1, retried: 2 }],
      [{ at, delivered: 2, failed: 1, retried: 2, held: 0 }],
    );

    const shown = OperatorView.activity(activity, {
      [`chat-${marker}`]: {
        url: `https://chat.example.test/hooks/${marker}?key=${marker}`,
      },
    });

    expect(shown).toMatchObject({
      stepMillis: 3_600_000,
      received: 3,
      receivedBefore: 1,
      delivered: 2,
      failed: 1,
      retried: 2,
    });
    expect(shown.sources).toEqual([
      { source: "github", received: 3, delivered: 2, failed: 1, retried: 2 },
    ]);
    expect(shown.steps).toEqual([{ at, delivered: 2, failed: 1, retried: 2 }]);
    expect(shown.destinations).toEqual([
      { host: "chat.example.test", delivered: 2, failed: 1, retried: 2 },
    ]);
    // Nothing but hosts crosses: no name, no path, no query.
    expect(encoded(OperatorActivity, shown)).not.toContain(marker);
  });

  test("destinations sharing a host are added together, most failures first, then most retried", () => {
    const activity = activityWith([
      { destination: "billing", delivered: 5, failed: 0, retried: 1 },
      { destination: "audit", delivered: 1, failed: 2, retried: 0 },
      { destination: "billing-eu", delivered: 3, failed: 1, retried: 4 },
      { destination: "slack", delivered: 9, failed: 0, retried: 3 },
    ]);

    const shown = OperatorView.activity(activity, {
      billing: { url: "https://api.acme.test/billing" },
      "billing-eu": { url: "https://api.acme.test/eu/billing" },
      audit: { url: "http://localhost:3000/audit" },
      slack: { url: "https://hooks.slack.test/services/T0/B0/x" },
    });

    expect(shown.destinations).toEqual(
      [
        { host: "api.acme.test", delivered: 8, failed: 1, retried: 5 },
        { host: "localhost:3000", delivered: 1, failed: 2, retried: 0 },
        { host: "hooks.slack.test", delivered: 9, failed: 0, retried: 3 },
      ].sort((a, b) => b.failed - a.failed || b.retried - a.retried),
    );
  });

  test("a destination routing no longer has is counted under no host", () => {
    const activity = activityWith([
      { destination: `gone-${marker}`, delivered: 1, failed: 3, retried: 0 },
      { destination: "toString", delivered: 1, failed: 0, retried: 0 },
      { destination: "kept", delivered: 4, failed: 0, retried: 0 },
    ]);

    const shown = OperatorView.activity(activity, {
      kept: { url: "https://kept.example.test/in" },
    });

    expect(shown.destinations).toEqual([
      { host: null, delivered: 2, failed: 3, retried: 0 },
      { host: "kept.example.test", delivered: 4, failed: 0, retried: 0 },
    ]);
    expect(encoded(OperatorActivity, shown)).not.toContain(marker);
  });

  test("a page of deliveries keeps its cursor and shows each without its URL", () => {
    const delivery = Delivery.create({
      id: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      source: "github",
      target: {
        destination: `chat-${marker}`,
        url: `https://chat.example.test/hooks/${marker}`,
        timeoutSeconds: 30,
        via: "dispatch",
      },
      at,
    });

    const page = OperatorView.deliveryPage({
      items: [delivery],
      next: delivery.id,
    });

    expect(page.next).toBe(delivery.id);
    expect(page.items.map((item) => item.destinationHost)).toEqual([
      "chat.example.test",
    ]);
    expect(encoded(OperatorDeliveryPage, page)).not.toContain(marker);
  });

  test("presence says whether a machine listens, not which or whose", () => {
    const listening = new Presence({
      listening: new Listening({
        listener: ListenerId.make("lsn_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        machine: `laptop-${marker}`,
        principal: new SignedInUser({ userId: UserId.make(`user_${marker}`) }),
        connectedAt: at,
        heardAt: at,
        online: true,
      }),
    });

    const shown = OperatorView.presence(listening);
    const nobody = OperatorView.presence(new Presence({ listening: null }));

    expect(shown).toMatchObject({ listening: true, online: true });
    expect(encoded(OperatorPresence, shown)).not.toContain(marker);
    expect(nobody).toMatchObject({
      listening: false,
      online: false,
      connectedAt: null,
    });
  });
});
