/** Hold an attempt across a routing change to exercise retry and replay identity. */
import { standardVerifies } from "./support/Signatures.ts";
import { TestClock } from "effect/testing";
import { claimLease } from "@durablehooks/delivery/domain/Delivery";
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
const routesFor = (extra: Record<string, unknown> = {}) =>
  routing({
    destinations: {
      app: { url: "https://actions.invalid/github/team/all" },
      "team.main": { url: urlOf("main"), events: ["github.notice"] },
      ...extra,
    },
    connections: [{ source: "github", destination: "app" }],
  });
const subscribed = routesFor();
const mixed = routesFor({
  "team.slack": {
    url: "https://actions.invalid/slack/C0123456789/acme/widgets",
    events: ["github.notice"],
  },
});
const approval = "a".repeat(64);
const claim = Effect.fnUntraced(function* (h: ObjectHarness.ObjectHarness) {
  const [id] = (yield* h.receive("/github")).deliveries;
  if (!id) throw new Error("expected transformation");
  const job = Option.getOrThrow(yield* h.client.claimDelivery(id));
  if (!job.claimId || job.queuedVersion === undefined || !job.queuedSubscribers)
    throw new Error("missing claimed route");
  return {
    deliveryId: job.deliveryId,
    claimId: job.claimId,
    parent: job.requestId,
    version: job.queuedVersion,
    queuedVersion: job.queuedVersion,
    queuedSubscribers: job.queuedSubscribers,
  };
});

it.effect(
  "a native route cannot reserve an ID without a subscriber or on stale routing",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(subscribed);
      const origin = yield* claim(h);
      for (const invalid of [
        { ...origin, queuedSubscribers: [] },
        { ...origin, version: 0 },
      ]) {
        expect(
          (yield* Effect.flip(h.client.publish(notice, invalid)))._tag,
        ).toBe("EventConflict");
      }
      expect((yield* h.client.publish(notice, origin)).deliveries).toHaveLength(
        1,
      );
    }),
);

it.effect("an expired transformation cannot decide the replay's fan-out", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    yield* h.client.applyRouting(subscribed);
    const old = yield* claim(h);
    yield* TestClock.adjust(claimLease);
    expect((yield* Effect.flip(h.client.publish(notice, old)))._tag).toBe(
      "EventConflict",
    );
    const { version } = yield* h.client.applyRouting(
      routesFor({
        "team.new": { url: urlOf("new"), events: ["github.notice"] },
      }),
    );
    yield* h.client.replayRequest(old.parent, null, "anyone");
    const next = Option.getOrThrow(
      yield* h.client.claimDelivery(old.deliveryId),
    );
    if (!next.claimId || !next.queuedSubscribers)
      throw new Error("missing replay claim");
    expect(
      (yield* Effect.flip(h.client.publish(notice, { ...old, version })))._tag,
    ).toBe("EventConflict");
    const fresh = yield* h.client.publish(notice, {
      ...old,
      version,
      queuedVersion: version,
      claimId: next.claimId,
      queuedSubscribers: next.queuedSubscribers,
    });
    expect(fresh.deliveries).toHaveLength(2);
    expect((yield* h.client.publish(notice, old)).request.id).toBe(
      fresh.request.id,
    );
  }),
);

it.effect("an application cannot claim a verified publication's receipt", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    const app = yield* h.client.publish(notice);
    expect(app.deliveries).toHaveLength(0);
    yield* h.client.applyRouting(subscribed);
    const send = h.client.publish(notice, yield* claim(h));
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
      yield* h.client.applyRouting(subscribed);
      const origin = yield* claim(h);
      const original = yield* h.client.publish(notice, origin);
      const approved = { ...(yield* claim(h)), approval };
      const dedicated = yield* h.client.publish(notice, approved);
      expect(dedicated.request.id).toBe(original.request.id);
      const removed = yield* h.client.applyRouting(
        routing({ destinations: {}, connections: [] }),
        true,
      );
      expect(
        (yield* h.client.publish(notice, {
          ...approved,
          version: removed.version,
        })).request.id,
      ).toBe(original.request.id);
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
        (yield* h.client.publish(later, yield* claim(h))).deliveries,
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
    if (
      !job.claimId ||
      job.queuedVersion === undefined ||
      !job.queuedSubscribers
    )
      throw new Error("missing subscriber snapshot");
    const result = yield* Effect.result(
      h.client.publish(notice, {
        parent: job.requestId,
        claimId: job.claimId,
        deliveryId: job.deliveryId,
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
      yield* h.client.applyRouting(mixed);
      const origin = yield* claim(h);
      const first = yield* h.client.publish(notice, { ...origin, approval });
      expect(first.deliveries).toHaveLength(2);
      for (const retry of [origin, yield* claim(h)]) {
        expect((yield* h.client.publish(notice, retry)).request.id).toBe(
          first.request.id,
        );
      }
    }),
);

it.effect(
  "later Slack approval adds only Slack and keeps the HTTP receipt",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(mixed);
      const origin = yield* claim(h);
      const result = yield* h.client.publish(notice, origin);
      const targets = (id: typeof result.request.id) =>
        h.client
          .requestDeliveries(id)
          .pipe(Effect.map((rows) => rows.map((d) => d.delivery.destination)));
      expect(yield* targets(result.request.id)).toEqual(["team.main"]);
      const approved = { ...(yield* claim(h)), approval };
      // An earlier HTTP-only receipt cannot acknowledge new Slack work.
      expect(
        (yield* Effect.flip(
          h.client.publish(notice, { ...approved, version: 0 }),
        ))._tag,
      ).toBe("EventConflict");
      const second = yield* h.client.publish(notice, approved);
      expect(second.deliveries).toHaveLength(1);
      expect(yield* targets(second.request.id)).toEqual(["team.slack"]);
      expect(
        (yield* h.client.publish(notice, { ...origin, approval })).request.id,
      ).toBe(result.request.id);
      expect((yield* h.client.publish(notice, approved)).request.id).toBe(
        second.request.id,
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

it.effect(
  "different content cannot claim shared HTTP work while adding Slack",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(mixed);
      const earlier = yield* h.client.publish(notice, yield* claim(h));
      const approved = { ...(yield* claim(h)), approval };
      const other = { ...notice, data: { text: "changed" } };
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(
          (yield* Effect.flip(h.client.publish(other, approved)))._tag,
        ).toBe("EventConflict");
      }
      const events = (yield* h.client.listRequests({ limit: 50 })).items.filter(
        (r) => r.source === "@team",
      );
      expect(events).toHaveLength(2);
      const child = events.find((r) => r.id !== earlier.request.id);
      if (!child) throw new Error("missing approved event");
      expect(
        (yield* h.client.requestDeliveries(child.id)).map(
          (d) => d.delivery.destination,
        ),
      ).toEqual(["team.slack"]);
      expect(
        (yield* h.client.getRequest(child.id)).headers[
          "x-durablehooks-approval"
        ],
      ).toBe(approval);
    }),
);

for (const change of ["add", "replace"] as const) {
  it.effect(
    "a shared receipt covers only recorded endpoint generations on " + change,
    () =>
      Effect.gen(function* () {
        const h = yield* ObjectHarness.make();
        yield* h.client.applyRouting(mixed);
        const first = yield* h.client.publish(notice, {
          ...(yield* claim(h)),
          approval,
        });
        expect(first.deliveries).toHaveLength(2);
        if (change === "replace") {
          yield* h.client.applyRouting(
            routing({ destinations: {}, connections: [] }),
            true,
          );
        }
        const name = change === "add" ? "team.new" : "team.main";
        yield* h.client.applyRouting(
          routesFor({
            [name]: { url: urlOf("new"), events: ["github.notice"] },
          }),
          true,
        );
        const next = yield* claim(h);
        const result = yield* h.client.publish(notice, next);
        expect(
          (yield* h.client.requestDeliveries(result.request.id)).map(
            (d) => d.delivery.destination,
          ),
        ).toEqual([name]);
        expect((yield* h.client.publish(notice, next)).request.id).toBe(
          result.request.id,
        );
      }),
  );
}

it.effect(
  "a queued HTTP delivery cannot become a Slack post on a URL edit",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(subscribed);
      const approved = { ...(yield* claim(h)), approval };
      const [id] = (yield* h.client.publish(notice, approved)).deliveries;
      if (!id) throw new Error("missing HTTP delivery");
      const slack = "https://actions.invalid/slack/C0123456789/acme/widgets";
      const { version } = yield* h.client.applyRouting(
        routesFor({ "team.main": { url: slack, events: ["github.notice"] } }),
        true,
      );
      expect(Option.getOrThrow(yield* h.client.claimDelivery(id)).url).toBe(
        urlOf("main"),
      );
      expect(
        (yield* Effect.flip(
          h.client.publish(
            { ...notice, id: "github:old" },
            { ...approved, version },
          ),
        ))._tag,
      ).toBe("EventConflict");
      const [next] = (yield* h.client.publish(
        { ...notice, id: "github:new" },
        { ...(yield* claim(h)), approval },
      )).deliveries;
      if (!next) throw new Error("missing Slack delivery");
      expect(Option.getOrThrow(yield* h.client.claimDelivery(next)).url).toBe(
        slack,
      );
    }),
);

it.effect(
  "an unrelated HTTP receipt cannot block a Slack-only publication",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(subscribed);
      yield* h.client.publish(notice, yield* claim(h));
      yield* h.client.applyRouting(
        routesFor({
          "team.main": { url: urlOf("main"), events: ["invoice.paid"] },
          "team.slack": mixed.destinations["team.slack"],
        }),
      );
      const approved = { ...(yield* claim(h)), approval };
      const other = { ...notice, data: { text: "enrolled" } };
      const result = yield* h.client.publish(other, approved);
      expect(
        (yield* h.client.requestDeliveries(result.request.id)).map(
          (d) => d.delivery.destination,
        ),
      ).toEqual(["team.slack"]);
      expect((yield* h.client.publish(other, approved)).request.id).toBe(
        result.request.id,
      );
    }),
);

it.effect(
  "a second approved input retains its own receipt after approval is removed",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routesFor({
          "team.main": { url: urlOf("main"), events: ["invoice.paid"] },
          "team.slack": mixed.destinations["team.slack"],
        }),
      );
      const first = yield* h.client.publish(notice, {
        ...(yield* claim(h)),
        approval,
      });
      const second = yield* claim(h);
      expect(
        (yield* h.client.publish(notice, { ...second, approval })).request.id,
      ).toBe(first.request.id);
      expect((yield* h.client.publish(notice, second)).request.id).toBe(
        first.request.id,
      );
    }),
);
