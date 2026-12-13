/**
 * Deliveries over the relay's socket (docs/relay.md, section 2), a machine's
 * half played by the test: `Waiting` when one is stored for the machine,
 * `Take` handing out the oldest, signed as the dispatcher's are, or
 * `Nothing`, and `Outcome` recorded as the machine's attempt, answered
 * `Settled`, again for one sent twice, or `Forgotten`. A destination the
 * dispatcher sends to on the same source is never the machine's; a
 * machine's failure opens an issue and its success resolves it; a replay is
 * offered to the machine again; and a machine's attempt keeps its
 * response's headers by the environment's own rule.
 *
 * On the harness (`support/ObjectHarness.ts`). That a body of 5 MiB comes
 * down in one frame, and an `Outcome` is recorded after the object was
 * evicted, are the integration layer's (`test/integration/relay.test.ts`).
 */
import { expect } from "bun:test";
import {
  type Down,
  type Job,
  Outcome,
  Take,
  UpFrame,
} from "@durablehooks/api/Relay";
import type { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Redacted, Schema } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";
import { standardVerifies } from "./support/Signatures.ts";
import type * as Sockets from "./support/Sockets.ts";

const encodeUp = Schema.encodeSync(UpFrame);

/** Where the machine's app is, as routing names it. */
const machineApp = "http://localhost:3000/webhooks/stripe";

/** A page as the API asks for one when told no size. */
const limit = 50;

const ok = new Responded({
  status: 200,
  contentType: "text/plain",
  bodyExcerpt: new TextEncoder().encode("ok"),
});

const failedWith = (status: number) =>
  new Responded({ status, contentType: null, bodyExcerpt: new Uint8Array() });

/**
 * An environment whose source `stripe` goes `via: "listen"` to the
 * machine's app, as `app`, and, if asked, to the dispatcher's destination
 * `audit` too.
 */
const setUp = (
  options: {
    readonly alsoDispatched?: boolean;
    readonly directoryAccess?: ObjectHarness.Options["directoryAccess"];
  } = {},
) =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make({
      directoryAccess: options.directoryAccess,
    });
    yield* h.client.applyRouting(
      routingTo({
        app: { url: machineApp, via: "listen" },
        ...(options.alsoDispatched ? { audit: urlOf("audit") } : {}),
      }),
    );
    h.destinations.answer(urlOf("audit"), Destinations.ok);
    return h;
  });

/** A listener's socket, welcomed. */
const listen = (h: ObjectHarness.ObjectHarness) =>
  Effect.gen(function* () {
    const socket = yield* h.relay.listen();
    expect((yield* socket.nextFrame)._tag).toBe("Welcome");
    return socket;
  });

/** Sends `Take` and returns the answer, which must be a `Job`. */
const takeJob = (socket: Sockets.Client, claims?: true) =>
  Effect.gen(function* () {
    yield* socket.send(encodeUp(new Take({ claims })));
    const answer: Down = yield* socket.nextFrame;
    expect(answer._tag).toBe("Job");
    return (answer as Job).job;
  });

const outcomeFor = (
  deliveryId: DeliveryId,
  outcome: Responded = ok,
  durationMillis = 42,
  claimId?: ClaimId,
) =>
  encodeUp(
    new Outcome({
      deliveryId,
      durationMillis,
      outcome,
      ...(claimId === undefined ? {} : { claimId }),
    }),
  );

it.effect(
  "a webhook for the machine: Waiting, Take gives the request to make, Outcome settles it",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      const socket = yield* listen(h);
      // Not valid UTF-8, so a body that was re-encoded as text would differ.
      const body = new Uint8Array([123, 0, 255, 254, 16, 128, 125]);

      const received = yield* h.receive("/stripe/events", { body });
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");

      const job = yield* takeJob(socket);
      expect(job.deliveryId).toBe(deliveryId);
      expect(job.requestId).toBe(received.request.id);
      expect(job.method).toBe("POST");
      expect(job.url).toBe(machineApp);
      expect(job.body).toEqual(body);
      expect(job.headers).toMatchObject({
        "content-type": "application/json",
        "stripe-signature": "t=1,v1=abc",
        "x-durablehooks-request-id": received.request.id,
        "x-durablehooks-delivery-id": deliveryId,
      });
      // Signed as the dispatcher's are: ours, for the destination's secret,
      // made as it was handed out.
      const secret = Redacted.value(
        (yield* h.client.revealDestinationSecret("app", "anyone")).secret,
      );
      expect(job.headers["webhook-id"]).toBe(deliveryId);
      expect(standardVerifies(job, secret)).toBe(true);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      expect(job.headers["webhook-timestamp"]).toBe(
        String(Math.floor(now / 1000)),
      );
      expect(job.headers["x-durablehooks-verified"]).toBeUndefined();
      expect(
        (yield* h.client.getDelivery(deliveryId)).delivery.claimedUntil,
      ).not.toBeNull();

      yield* socket.send(outcomeFor(deliveryId, ok, 1500));
      expect(yield* socket.nextFrame).toMatchObject({
        _tag: "Settled",
        deliveryId,
        status: "delivered",
      });
      const settled = yield* h.client.getDelivery(deliveryId);

      expect(settled.delivery.status).toBe("delivered");
      expect(settled.delivery.responseStatus).toBe(200);
      expect(settled.attempts).toHaveLength(1);
      expect(settled.attempts[0]?.durationMillis).toBe(1500);
      expect(settled.attempts[0]?.outcome).toEqual(ok);
      // The environment's clock: when the outcome arrived, less its duration.
      expect(DateTime.toEpochMillis(settled.attempts[0]!.startedAt)).toBe(
        now - 1500,
      );
    }),
);

it.effect("Take with nothing waiting gives Nothing", () =>
  Effect.gen(function* () {
    const h = yield* setUp();
    const socket = yield* listen(h);
    yield* socket.send(encodeUp(new Take({})));
    expect((yield* socket.nextFrame)._tag).toBe("Nothing");
  }),
);

it.effect("a backlog made while nobody listened comes down oldest first", () =>
  Effect.gen(function* () {
    const h = yield* setUp();
    const posted: Array<DeliveryId> = [];
    for (const n of [1, 2, 3]) {
      const received = yield* h.receive("/stripe", { body: `{"n":${n}}` });
      posted.push(received.deliveries[0]!);
    }

    const socket = yield* listen(h);
    const taken = [
      yield* takeJob(socket),
      yield* takeJob(socket),
      yield* takeJob(socket),
    ];
    yield* socket.send(encodeUp(new Take({})));

    expect(taken.map((job) => job.deliveryId)).toEqual(posted);
    expect(taken.map((job) => new TextDecoder().decode(job.body))).toEqual([
      '{"n":1}',
      '{"n":2}',
      '{"n":3}',
    ]);
    // All three are held, so a fourth Take finds nothing.
    expect((yield* socket.nextFrame)._tag).toBe("Nothing");
  }),
);

it.effect(
  "a machine's attempt keeps its response's headers (as the rule keeps them, whatever it sent) and what Take handed out; one from a dh listen before them has none",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      const socket = yield* listen(h);
      /** Receives a webhook, takes it and reports `outcome`; the attempt whole. */
      const attemptOf = (outcome: Responded) =>
        Effect.gen(function* () {
          const received = yield* h.receive("/stripe");
          const deliveryId = received.deliveries[0]!;
          expect((yield* socket.nextFrame)._tag).toBe("Waiting");
          yield* takeJob(socket);
          yield* socket.send(outcomeFor(deliveryId, outcome));
          expect(yield* socket.nextFrame).toMatchObject({ _tag: "Settled" });
          const timeline = yield* h.client.requestTimeline(received.request.id);
          const [lane] = timeline.lanes;
          expect(lane).toMatchObject({ via: "listen", status: "delivered" });
          const attempts = (lane?.steps ?? []).filter(
            (step) => step._tag === "Attempt",
          );
          expect(attempts).toHaveLength(1);
          const [step] = attempts;
          if (step?._tag !== "Attempt") throw new Error("no attempt");
          return yield* h.client.attempt(deliveryId, step.attemptId);
        });

      const reported = {
        headers: [
          { name: "x-request-id", value: "from-the-app" },
          { name: "set-cookie", value: null },
        ],
        cut: false,
      };
      const withHeaders = yield* attemptOf(
        new Responded({
          status: ok.status,
          contentType: ok.contentType,
          bodyExcerpt: ok.bodyExcerpt,
          headers: reported,
        }),
      );
      // Written as an older `dh listen` writes it: no headers at all.
      const before = yield* attemptOf(ok);
      // Written as no `dh listen` writes it: more headers than are kept, and
      // a cookie's value. The environment keeps them by its own rule.
      const forged = yield* attemptOf(
        new Responded({
          status: ok.status,
          contentType: ok.contentType,
          bodyExcerpt: ok.bodyExcerpt,
          headers: {
            headers: [
              { name: "Set-Cookie", value: "session=secret" },
              ...Array.from({ length: 199 }, (_, index) => ({
                name: `x-${index}`,
                value: "v",
              })),
            ],
            cut: false,
          },
        }),
      );

      expect(withHeaders.attempt.outcome).toMatchObject({
        _tag: "Responded",
        status: 200,
        headers: reported,
      });
      expect(before.attempt.outcome._tag).toBe("Responded");
      expect("headers" in before.attempt.outcome).toBe(false);
      const kept =
        forged.attempt.outcome._tag === "Responded"
          ? forged.attempt.outcome.headers
          : undefined;
      expect(kept?.headers).toHaveLength(50);
      expect(kept?.headers[0]).toEqual({ name: "set-cookie", value: null });
      expect(kept?.cut).toBe(true);
      // `Take` kept what it handed out, ours described, for both.
      for (const detail of [withHeaders, before]) {
        expect(detail.sent?.added).toContainEqual(
          expect.objectContaining({
            _tag: "Signature",
            name: "webhook-signature",
          }),
        );
      }
    }),
);

it.effect(
  "an Outcome sent again is Settled again, and recorded once; one for an unknown delivery is Forgotten",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      const socket = yield* listen(h);
      const received = yield* h.receive("/stripe");
      const deliveryId = received.deliveries[0]!;
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      yield* takeJob(socket);

      yield* socket.send(outcomeFor(deliveryId));
      const first = yield* socket.nextFrame;
      yield* socket.send(outcomeFor(deliveryId));
      const again = yield* socket.nextFrame;
      const unknown = "dlv_01M8F0TE5CYABT9AWXMDS4RYV2" as DeliveryId;
      yield* socket.send(outcomeFor(unknown));
      const forgotten = yield* socket.nextFrame;

      expect(first).toEqual(again);
      expect(again).toMatchObject({ _tag: "Settled", status: "delivered" });
      expect((yield* h.client.getDelivery(deliveryId)).attempts).toHaveLength(
        1,
      );
      expect(forgotten).toMatchObject({
        _tag: "Forgotten",
        deliveryId: unknown,
      });
    }),
);

it.effect(
  "a destination the dispatcher sends to, on the same source, is still delivered by it",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp({ alsoDispatched: true });
      const socket = yield* listen(h);
      const received = yield* h.receive("/stripe");
      const [forMachine, forDispatcher] = received.deliveries;
      if (forMachine === undefined || forDispatcher === undefined) {
        throw new Error("two deliveries were expected");
      }

      const delivered = yield* h.settled(forDispatcher);
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      const job = yield* takeJob(socket);
      yield* socket.send(encodeUp(new Take({})));

      expect(delivered.delivery.status).toBe("delivered");
      expect(h.destinations.arrivalsOf(forDispatcher)).toHaveLength(1);
      // The dispatcher never sends the machine's.
      expect(h.destinations.arrivalsOf(forMachine)).toEqual([]);
      expect(h.sent().dispatch.map((message) => message.deliveryId)).toEqual([
        forDispatcher,
      ]);
      expect(job.deliveryId).toBe(forMachine);
      // The machine is never given the dispatcher's.
      expect((yield* socket.nextFrame)._tag).toBe("Nothing");
      expect((yield* h.client.getDelivery(forMachine)).delivery.status).toBe(
        "pending",
      );
    }),
);

it.effect(
  "a machine's failed attempt opens an issue for its destination, and its next success resolves it",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      const socket = yield* listen(h);
      const received = yield* h.receive("/stripe");
      const deliveryId = received.deliveries[0]!;
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      yield* takeJob(socket);
      yield* socket.send(outcomeFor(deliveryId, failedWith(502), 7));
      expect(yield* socket.nextFrame).toMatchObject({
        _tag: "Settled",
        status: "failed",
      });

      const [issue] = (yield* h.client.listIssues({ limit, state: "open" }))
        .items;
      expect(issue).toMatchObject({
        destination: "app",
        kind: "502",
        attemptsFailed: 1,
        deliveriesAffected: 1,
        last: { deliveryId, failure: { _tag: "Responded", status: 502 } },
      });

      // Replayed and delivered by the machine: the issue is resolved.
      yield* h.client.replayDelivery(deliveryId, "anyone");
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      const replay = yield* takeJob(socket, true);
      yield* socket.send(outcomeFor(deliveryId, ok, 42, replay.claimId));
      expect(yield* socket.nextFrame).toMatchObject({
        _tag: "Settled",
        status: "delivered",
      });
      const resolved = yield* h.client.getIssue(issue!.id);
      expect(resolved.state).toBe("resolved");
      expect(resolved.resolved).toMatchObject({
        _tag: "Delivered",
        deliveryId,
      });
    }),
);

it.effect(
  "a delivery for the machine replayed through the API is offered to it again, as its second attempt",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      const socket = yield* listen(h);
      const received = yield* h.receive("/stripe");
      const deliveryId = received.deliveries[0]!;
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      yield* takeJob(socket);
      yield* socket.send(outcomeFor(deliveryId, failedWith(500), 7));
      expect(yield* socket.nextFrame).toMatchObject({
        _tag: "Settled",
        status: "failed",
      });

      const replayed = yield* h.client.replayDelivery(deliveryId, "anyone");
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      const job = yield* takeJob(socket, true);
      yield* socket.send(outcomeFor(deliveryId, ok, 42, job.claimId));
      const settled = yield* socket.nextFrame;
      const after = yield* h.client.getDelivery(deliveryId);

      expect(replayed.status).toBe("pending");
      expect(job.deliveryId).toBe(deliveryId);
      expect(job.headers["x-durablehooks-attempt"]).toBe("2");
      expect(settled).toMatchObject({ _tag: "Settled", status: "delivered" });
      expect(after.attempts.map((attempt) => attempt.number)).toEqual([1, 2]);
    }),
);

it.effect(
  "an old listener can reconnect and finish once, but cannot claim a replay or settle its successor",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      const old = yield* listen(h);
      const {
        deliveries: [id],
      } = yield* h.receive("/stripe");
      expect((yield* old.nextFrame)._tag).toBe("Waiting");
      yield* old.send('{"_tag":"Take"}');
      const first = yield* old.nextFrame;
      expect(first._tag).toBe("Job");
      expect((first as Job).job.claimId).toBeUndefined();
      yield* old.close();
      const again = yield* listen(h);
      const legacy = outcomeFor(id!, failedWith(500));
      expect(legacy).not.toContain("claimId");
      yield* again.send(legacy);
      expect(yield* again.nextFrame).toMatchObject({
        _tag: "Settled",
        status: "failed",
      });
      yield* h.client.replayDelivery(id!, "anyone");
      expect((yield* again.nextFrame)._tag).toBe("Waiting");
      yield* again.send('{"_tag":"Take"}');
      expect(again.closed()?.code).toBe(4002);
      expect(
        (yield* h.client.getDelivery(id!)).delivery.claimedUntil,
      ).toBeNull();

      const current = yield* listen(h);
      const job = yield* takeJob(current, true);
      expect(job.claimId).toBeDefined();
      yield* current.send(legacy);
      expect(yield* current.nextFrame).toMatchObject({
        _tag: "Settled",
        status: "pending",
        ignored: true,
      });
      expect((yield* h.client.getDelivery(id!)).attempts).toHaveLength(1);
      yield* current.send(outcomeFor(id!, ok, 42, job.claimId));
      expect(yield* current.nextFrame).toMatchObject({
        _tag: "Settled",
        claimId: job.claimId,
        status: "delivered",
      });
      expect((yield* h.client.getDelivery(id!)).attempts).toHaveLength(2);
    }),
);

it.effect(
  "pipelined Takes let an old listener finish every active job before requiring an upgrade",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      const socket = yield* listen(h);
      const start = Effect.gen(function* () {
        yield* h.receive("/stripe");
        expect((yield* socket.nextFrame)._tag).toBe("Waiting");
        return (yield* takeJob(socket)).deliveryId;
      });
      const original = yield* start;
      yield* socket.send(outcomeFor(original));
      expect((yield* socket.nextFrame)._tag).toBe("Settled");

      const running = [yield* start, yield* start];
      yield* h.client.replayDelivery(original, "anyone");
      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      for (const deliveryId of running) {
        yield* socket.send('{"_tag":"Take"}');
        expect(socket.closed()).toBeNull();
        expect((yield* socket.nextFrame)._tag).toBe("Nothing");
        yield* socket.send(outcomeFor(deliveryId));
        expect(yield* socket.nextFrame).toMatchObject({
          _tag: "Settled",
          deliveryId,
          status: "delivered",
        });
        expect((yield* h.client.getDelivery(deliveryId)).attempts).toHaveLength(
          1,
        );
      }

      expect((yield* socket.nextFrame)._tag).toBe("Waiting");
      yield* socket.send('{"_tag":"Take"}');
      expect(socket.closed()?.code).toBe(4002);
      expect(
        (yield* h.client.getDelivery(original)).delivery.claimedUntil,
      ).toBeNull();
      const upgraded = yield* listen(h);
      expect((yield* takeJob(upgraded, true)).deliveryId).toBe(original);
    }),
);

it.effect(
  "an abandoned legacy job stops blocking the upgrade when its lease expires",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp();
      yield* h.receive("/stripe");
      const original = yield* listen(h);
      const job = yield* takeJob(original);
      yield* original.close();
      yield* h.advance("90 seconds");
      const replacement = yield* listen(h);
      yield* replacement.send('{"_tag":"Take"}');
      expect(replacement.closed()?.code).toBe(4002);
      const upgraded = yield* listen(h);
      expect((yield* takeJob(upgraded, true)).deliveryId).toBe(job.deliveryId);
    }),
);

it.effect(
  "a webhook admitted at ingress cannot write after directory revocation",
  () =>
    Effect.gen(function* () {
      const h = yield* setUp({ directoryAccess: () => Effect.succeed(false) });
      expect((yield* h.receive("/stripe").pipe(Effect.flip))._tag).toBe(
        "EnvironmentGone",
      );
    }),
);

it.effect("a claim made during revocation never sends the payload", () =>
  Effect.gen(function* () {
    let checking = false;
    let allowed = true;
    const h = yield* setUp({
      directoryAccess: () =>
        Effect.sync(() => {
          const admit = allowed;
          if (checking) allowed = false;
          return admit;
        }),
    });
    const socket = yield* listen(h);
    yield* h.receive("/stripe");
    yield* socket.nextFrame;
    checking = true;
    yield* socket.send(encodeUp(new Take({ claims: true })));
    expect(socket.pending()).toEqual([]);
    expect(socket.closed()?.code).toBe(1001);
  }),
);

it.effect(
  "a directory outage permits settlement of the current claim but no new work",
  () =>
    Effect.gen(function* () {
      let online = true;
      const h = yield* setUp({
        directoryAccess: () =>
          online
            ? Effect.succeed(true)
            : Effect.fail(
                new PersistenceError({
                  operation: "directory",
                  cause: "offline",
                }),
              ),
      });
      const socket = yield* listen(h);
      yield* h.receive("/stripe");
      yield* socket.nextFrame;
      const job = yield* takeJob(socket, true);
      online = false;
      const unknown = "dlv_01M8F0TE5CYABT9AWXMDS4RYV2" as DeliveryId;
      yield* socket.send(outcomeFor(unknown, ok, 42, job.claimId));
      expect(yield* socket.nextFrame).toEqual({
        _tag: "Forgotten",
        deliveryId: unknown,
        claimId: job.claimId,
      });
      yield* socket.send(outcomeFor(job.deliveryId));
      expect(yield* socket.nextFrame).toEqual({
        _tag: "Forgotten",
        deliveryId: job.deliveryId,
      });
      expect(
        (yield* h.client.getDelivery(job.deliveryId)).delivery.status,
      ).toBe("pending");
      yield* socket.send(outcomeFor(job.deliveryId, ok, 42, job.claimId));
      expect(
        (yield* h.client.getDelivery(job.deliveryId)).delivery.status,
      ).toBe("delivered");
      expect((yield* socket.nextFrame)._tag).toBe("Settled");
      yield* socket.send(encodeUp(new Take({ claims: true })));
      expect(socket.closed()?.code).toBe(1001);
      expect(socket.pending()).toEqual([]);
    }),
);

it.effect("explicit revocation blocks even a matching claim", () =>
  Effect.gen(function* () {
    let allowed = true;
    const h = yield* setUp({ directoryAccess: () => Effect.succeed(allowed) });
    yield* h.receive("/stripe");
    const socket = yield* listen(h);
    const job = yield* takeJob(socket, true);
    allowed = false;
    yield* socket.send(outcomeFor(job.deliveryId, ok, 42, job.claimId));
    expect((yield* h.client.getDelivery(job.deliveryId)).delivery.status).toBe(
      "pending",
    );
    expect(socket.closed()?.code).toBe(1001);
    expect(socket.pending()).toEqual([]);
  }),
);

for (const claims of [true, undefined] as const) {
  it.effect(
    `a refused ${claims ? "claim-aware" : "legacy"} handoff is immediately available on reconnect`,
    () =>
      Effect.gen(function* () {
        let checks = 0;
        const h = yield* setUp({
          directoryAccess: () =>
            ++checks === 3
              ? Effect.fail(
                  new PersistenceError({
                    operation: "directory",
                    cause: "offline",
                  }),
                )
              : Effect.succeed(true),
        });
        const received = yield* h.receive("/stripe");
        const socket = yield* listen(h);
        yield* socket.send(encodeUp(new Take({ claims })));
        expect(socket.closed()?.code).toBe(1001);
        expect(socket.pending()).toEqual([]);
        const id = received.deliveries[0]!;
        expect(
          (yield* h.client.getDelivery(id)).delivery.claimedUntil,
        ).toBeNull();
        const next = yield* listen(h);
        expect((yield* takeJob(next, claims)).deliveryId).toBe(id);
      }),
  );
}
