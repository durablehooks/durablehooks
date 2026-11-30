/**
 * What an operator is shown of an environment's data: only the fields the
 * admin contract lists, and of a destination only its URL's host.
 */
import { describe, expect, test } from "bun:test";
import {
  OperatorActivity,
  OperatorDelivery,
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

  test("activity is shown without the destinations' names", () => {
    const activity = new Activity({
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
      steps: [],
      sources: [
        { source: "github", received: 3, delivered: 2, failed: 1, retried: 2 },
      ],
      destinations: [
        { destination: `chat-${marker}`, delivered: 2, failed: 1, retried: 2 },
      ],
    });

    const shown = OperatorView.activity(activity);

    expect(shown).toMatchObject({
      received: 3,
      delivered: 2,
      failed: 1,
      retried: 2,
    });
    expect(shown.sources).toEqual([
      { source: "github", received: 3, delivered: 2, failed: 1, retried: 2 },
    ]);
    expect(encoded(OperatorActivity, shown)).not.toContain(marker);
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
