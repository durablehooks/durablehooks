/** Hold an attempt across a routing change to exercise retry and replay identity. */
import { standardVerifies } from "./support/Signatures.ts";
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Latch, Option, Redacted, Schema } from "effect";
import { Subscription } from "@durablehooks/routing/domain/RoutingDefinition";
import { Publication } from "@durablehooks/routing/domain/Publication";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, urlOf } from "./support/Routes.ts";
for (const change of ["subscribe", "apply", "correct"] as const) {
  it.effect("subscriber retry, replay and signing after " + change, () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const first = urlOf("original"),
        moved = urlOf("replacement");
      const name = "acme.main";
      const events = ["invoice.paid"];
      const subscribe = (url: string) =>
        h.client.subscribe(
          Schema.decodeUnknownSync(Subscription)({
            recipient: "acme",
            endpoint: "main",
            url,
            events,
          }),
          "anyone",
        );
      const apply = (url: string) =>
        h.client.applyRouting(
          routing({
            destinations: { [name]: { url, events } },
            connections: [],
          }),
          true,
        );
      const publish = (id: string) =>
        h.client.publish(
          Schema.decodeUnknownSync(Publication)({
            recipient: "acme",
            id,
            type: "invoice.paid",
            data: {},
          }),
        );
      yield* subscribe(first);
      const original = yield* h.client.revealDestinationSecret(name, "anyone");
      const release = yield* Latch.make(false);
      h.destinations.answer(
        first,
        Destinations.held(
          release,
          Destinations.status(503, { body: "temporary" }),
        ),
      );
      h.destinations.answer(moved, Destinations.ok);
      const {
        deliveries: [id],
      } = yield* publish("inv_42");
      if (!id) throw new Error("expected delivery");
      yield* h.drain;
      expect(h.destinations.arrivalsOf(id)).toHaveLength(1);
      if (change !== "correct") {
        yield* h.client.applyRouting(
          routing({ destinations: {}, connections: [] }),
          true,
        );
        expect(yield* h.client.listSecrets()).toEqual([]);
      }
      if (change === "subscribe") yield* subscribe(moved);
      else yield* apply(moved);
      const active = yield* h.client.revealDestinationSecret(name, "anyone");
      expect(
        Redacted.value(active.secret) === Redacted.value(original.secret),
      ).toBe(change === "correct");
      expect((yield* h.client.listSecrets()).map((s) => s.name)).toEqual([
        name,
      ]);
      h.destinations.answer(first, Destinations.ok);
      yield* release.open;
      const expected = change === "correct" ? moved : first;
      const detail = yield* h.settled(id);
      expect(detail.attempts.map((a) => a.url)).toEqual([first, expected]);
      yield* h.client.replayDelivery(id, "anyone");
      expect((yield* h.settled(id)).attempts.map((a) => a.url)).toEqual([
        first,
        expected,
        expected,
      ]);
      for (const arrival of h.destinations.arrivalsOf(id)) {
        expect(standardVerifies(arrival, Redacted.value(original.secret))).toBe(
          true,
        );
      }
      const {
        deliveries: [next],
      } = yield* publish("inv_43");
      if (!next) throw new Error("expected another delivery");
      expect((yield* h.settled(next)).attempts.map((a) => a.url)).toEqual([
        moved,
      ]);
      const arrival = h.destinations.arrivalsOf(next)[0];
      if (!arrival) throw new Error("missing new delivery");
      expect(standardVerifies(arrival, Redacted.value(active.secret))).toBe(
        true,
      );
    }),
  );
}

it.effect(
  "direction scopes the failure count, list and bulk replay together",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const url = urlOf("shared");
      h.destinations.answer(
        url,
        Destinations.status(400, { body: "bad event" }),
      );
      yield* h.client.applyRouting(
        routing({
          destinations: {
            app: { url, retries: 0 },
            "acme.main": { url, retries: 0, events: ["invoice.paid"] },
          },
          connections: [{ source: "stripe", destination: "app" }],
        }),
      );
      const incoming = yield* h.receive("/stripe");
      const outgoing = yield* h.client.publish(
        Schema.decodeUnknownSync(Publication)({
          recipient: "acme",
          id: "inv_42",
          type: "invoice.paid",
          data: {},
        }),
      );
      yield* Effect.forEach(
        [...incoming.deliveries, ...outgoing.deliveries],
        h.settled,
      );
      for (const direction of ["incoming", "outgoing"] as const) {
        const query = { status: "failed", direction } as const;
        const listed = yield* h.client.listDeliveries({ ...query, limit: 1 });
        expect(listed.items.map((d) => d.id)).toEqual([
          ...(direction === "incoming"
            ? incoming.deliveries
            : outgoing.deliveries),
        ]);
        expect(listed.next).toBeNull();
        expect((yield* h.client.countDeliveries(query)).count).toBe(1);
      }
      h.destinations.answer(url, Destinations.ok);
      const replay = yield* h.client.replayDeliveries(
        { status: "failed", direction: "outgoing" },
        "anyone",
      );
      expect(replay.replayed).toEqual(outgoing.deliveries);
      expect(
        (yield* h.client.countDeliveries({
          status: "failed",
          direction: "incoming",
        })).count,
      ).toBe(1);
    }),
);

for (const check of ["retries", "issues"] as const) {
  it.effect("a retired subscriber keeps its own " + check, () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const first = urlOf("original"),
        replacement = urlOf("replacement");
      const apply = (url: string) =>
        h.client.applyRouting(
          routing({
            destinations: {
              "acme.main": { url, events: ["invoice.paid"], retries: 0 },
            },
            connections: [],
          }),
        );
      const publish = (id: string) =>
        Effect.gen(function* () {
          const receipt = yield* h.client.publish(
            Schema.decodeUnknownSync(Publication)({
              recipient: "acme",
              id,
              type: "invoice.paid",
              data: {},
            }),
          );
          const delivery = receipt.deliveries[0];
          if (!delivery) throw new Error("missing subscriber");
          return delivery;
        });
      const failure = Destinations.status(503, { body: "unavailable" });
      const release = yield* Latch.make(false);
      h.destinations.answer(first, Destinations.held(release, failure));
      h.destinations.answer(replacement, failure);
      yield* apply(first);
      const old = yield* publish("old");
      yield* h.drain;
      expect(h.destinations.arrivalsOf(old)).toHaveLength(1);
      yield* h.client.applyRouting(
        routing({ destinations: {}, connections: [] }),
      );
      yield* apply(replacement);
      h.destinations.answer(first, Destinations.ok);
      yield* release.open;
      const settled = yield* h.settled(old);
      if (check === "retries") {
        expect(settled.attempts).toHaveLength(1);
        expect(settled.delivery.status).toBe("failed");
        return;
      }
      const next = yield* publish("new");
      expect((yield* h.settled(next)).delivery.status).toBe("failed");
      yield* h.client.replayDelivery(old, "anyone");
      expect((yield* h.settled(old)).delivery.status).toBe("delivered");
      const live = yield* h.client.listIssues({ state: "live", limit: 10 });
      expect(live.items.map((i) => i.last.deliveryId)).toEqual([next]);
      expect(live.items[0]?.deliveriesAffected).toBe(1);
    }),
  );
}

const notice = Schema.decodeUnknownSync(Publication)({
  recipient: "team",
  id: "github:123",
  type: "github.notice",
  data: {},
});
const subscribed = routing({
  destinations: {
    "team.main": { url: urlOf("main"), events: ["github.notice"] },
  },
  connections: [],
});
it.effect(
  "a native route cannot reserve an ID without a subscriber or on stale routing",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const parent = (yield* h.receive("/github")).request.id;
      const before = yield* h.client.getRouting();
      const send = (version: number) =>
        h.client.publish(notice, {
          parent,
          version,
          queuedVersion: version,
          queuedSubscribers: ["team.main"],
        });
      expect((yield* Effect.flip(send(before.version)))._tag).toBe(
        "EventConflict",
      );
      const current = yield* h.client.applyRouting(subscribed);
      expect((yield* Effect.flip(send(before.version)))._tag).toBe(
        "EventConflict",
      );
      expect((yield* send(current.version)).deliveries).toHaveLength(1);
    }),
);
it.effect("an application cannot claim a verified publication's receipt", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    const parent = (yield* h.receive("/github")).request.id;
    const app = yield* h.client.publish(notice);
    expect(app.deliveries).toHaveLength(0);
    const current = yield* h.client.applyRouting(subscribed);
    const send = h.client.publish(notice, {
      parent,
      version: current.version,
      queuedVersion: current.version,
      queuedSubscribers: ["team.main"],
    });
    const native = yield* send;
    expect(native.request.id).not.toBe(app.request.id);
    expect(native.deliveries).toHaveLength(1);
    expect((yield* send).request.id).toBe(native.request.id);
    expect((yield* h.client.publish(notice)).request.id).toBe(app.request.id);
  }),
);

it.effect(
  "a committed route returns its receipt after removal but queued work cannot reach a replacement",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const first = yield* h.client.applyRouting(subscribed);
      const parent = (yield* h.receive("/github")).request.id;
      const origin = {
        parent,
        queuedVersion: first.version,
        queuedSubscribers: ["team.main"],
        version: first.version,
      };
      const original = yield* h.client.publish(notice, origin);
      const dedicated = yield* h.client.publish(notice, {
        ...origin,
        parent: (yield* h.receive("/github")).request.id,
        approval: "a".repeat(64),
      });
      expect(dedicated.request.id).not.toBe(original.request.id);
      const removed = yield* h.client.applyRouting(
        routing({ destinations: {}, connections: [] }),
        true,
      );
      const retry = yield* h.client.publish(notice, {
        ...origin,
        version: removed.version,
      });
      expect(retry.request.id).toBe(original.request.id);
      expect(retry.deliveries).toEqual(original.deliveries);
      const next = yield* h.client.applyRouting(subscribed);
      const later = { ...notice, id: "github:456" };
      expect(
        (yield* Effect.flip(
          h.client.publish(later, { ...origin, version: next.version }),
        ))._tag,
      ).toBe("EventConflict");
      expect(
        (yield* h.client.publish(later, {
          ...origin,
          version: next.version,
          queuedVersion: next.version,
        })).deliveries,
      ).toHaveLength(1);
    }),
);

it.effect("broadening a subscriber filter does not admit a queued notice", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    const routes = (topic: string) =>
      routing({
        destinations: {
          app: { url: "https://actions.invalid/github/team/all" },
          "team.main": { url: urlOf("main"), events: [topic] },
        },
        connections: [{ source: "github", destination: "app" }],
      });
    const first = yield* h.client.applyRouting(routes("invoice.paid"));
    const received = yield* h.receive("/github");
    const [id] = received.deliveries;
    if (!id) throw new Error("expected transformation");
    const next = yield* h.client.applyRouting(routes("github.notice"));
    const job = Option.getOrThrow(yield* h.client.claimDelivery(id));
    expect(job.queuedVersion).toBe(first.version);
    expect(job.queuedSubscribers).toEqual([]);
    if (job.queuedVersion === undefined || !job.queuedSubscribers)
      throw new Error("missing subscriber snapshot");
    const result = yield* Effect.result(
      h.client.publish(notice, {
        parent: job.requestId,
        version: next.version,
        queuedVersion: job.queuedVersion,
        queuedSubscribers: job.queuedSubscribers,
      }),
    );
    expect(result._tag).toBe("Failure");
  }),
);

it.effect(
  "a replay after bot key rotation recovers the same parent's receipt",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const { version } = yield* h.client.applyRouting(subscribed);
      const parent = (yield* h.receive("/github")).request.id;
      const origin = {
        parent,
        version,
        queuedVersion: version,
        queuedSubscribers: ["team.main"],
      };
      const first = yield* h.client.publish(notice, {
        ...origin,
        approval: "a".repeat(64),
      });
      const retry = yield* h.client.publish(notice, origin);
      expect(retry.request.id).toBe(first.request.id);
      expect(retry.deliveries).toEqual(first.deliveries);
    }),
);

it.effect(
  "a refused Slack action leaves matching HTTP subscribers eligible",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const { version } = yield* h.client.applyRouting(
        routing({
          destinations: {
            ...subscribed.destinations,
            "team.slack": {
              url: "https://actions.invalid/slack/C0123456789/acme/widgets",
              events: ["github.notice"],
            },
          },
          connections: [],
        }),
      );
      const parent = (yield* h.receive("/github")).request.id;
      const origin = {
        parent,
        version,
        queuedVersion: version,
        queuedSubscribers: ["team.main", "team.slack"],
      };
      const result = yield* h.client.publish(notice, origin);
      const deliveries = yield* h.client.requestDeliveries(result.request.id);
      expect(deliveries.map((d) => d.delivery.destination)).toEqual([
        "team.main",
      ]);
      expect((yield* h.client.publish(notice, origin)).request.id).toBe(
        result.request.id,
      );
      expect(
        (yield* Effect.flip(
          h.client.publish(
            { ...notice, id: "github:refused" },
            { ...origin, queuedSubscribers: ["team.slack"] },
          ),
        ))._tag,
      ).toBe("EventConflict");
    }),
);
