/**
 * Deliveries signed as they are handed out, run for real: a dispatcher's
 * `claim` and a machine's `take` on SQLite, with the real `Signing`, the
 * secrets through the real cipher, and routing for the source's scheme
 * (`SignedTestLayer`). Every signature is checked with `node:crypto`, as
 * the receiver would check it.
 *
 * Then a hand-out whose signing fails, or during whose signing something
 * else happens, on the stand-in signer (`TestSigning`): nothing is sent
 * unsigned, nothing is claimed or recorded, the delivery is claimable
 * again at once, and of two hand-outs of one delivery only one gets it.
 */
import { createHmac } from "node:crypto";
import { describe, expect } from "bun:test";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { Routing } from "@durablehooks/routing/application/Routing";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Effect, Option, Redacted, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { attempts, changeLog, secrets as secretsTable } from "../src/schema.ts";
import {
  environmentId,
  receiveInput,
  SignedTestLayer,
  TestLayer,
  TestSecretsKey,
  TestSigning,
} from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;
const mine = {
  destination: "mine",
  url: "http://localhost:3000/mine",
  timeoutSeconds: 30,
  via: "listen",
} satisfies DeliveryTarget;

const body = '{"type":"payment_intent.succeeded"}';
const stripeSecret = "whsec_stripe_endpoint_secret_1234";
const start = Date.UTC(2026, 11, 1, 12, 0, 0);
const startSeconds = start / 1000;

/** Routing with the stripe source verifying as Stripe. */
const stripeVerifies = Schema.decodeUnknownSync(RoutingDefinition)({
  sources: { stripe: { verify: "stripe" } },
  destinations: { billing: { url: billing.url } },
  connections: [{ source: "stripe", destination: "billing" }],
});

const verifiedAsStripe = new Verification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: {},
});

/** Stripe's header at `seconds`, as Stripe signs it. */
const stripeHeader = (seconds: number) =>
  `t=${seconds},v1=${createHmac("sha256", stripeSecret)
    .update(`${seconds}.${body}`)
    .digest("hex")}`;

/** Ours, as a Standard Webhooks library checks it. */
const standardSignature = (secret: string, id: string, seconds: number) =>
  `v1,${createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
  )
    .update(`${id}.${seconds}.${body}`)
    .digest("base64")}`;

/** The destination's signing secret, as the API reveals it. */
const revealed = (name: string) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    const shown = yield* secrets.revealDestination({
      environmentId,
      name,
      setBy: "usr_owner",
    });
    return Redacted.value(shown.secret);
  });

const receive = (
  targets: ReadonlyArray<DeliveryTarget>,
  overrides: Parameters<typeof receiveInput>[0] = {},
) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const received = yield* requests.receive(
      receiveInput({
        targets,
        body: new TextEncoder().encode(body),
        ...overrides,
      }),
    );
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    return deliveryId;
  });

const claimed = (id: DeliveryId) =>
  Effect.flatMap(Effect.service(Deliveries), (deliveries) =>
    deliveries.claim(id),
  );

const jobOf = (job: Option.Option<DispatchJob>) => {
  if (Option.isNone(job)) {
    throw new Error("nothing was handed out");
  }
  return job.value;
};

const logged = Effect.gen(function* () {
  const db = yield* Database;
  const rows = yield* db
    .select({ kind: changeLog.kind })
    .from(changeLog)
    .orderBy(asc(changeLog.seq));
  return rows.map((row) => row.kind);
});

const attemptRows = Effect.gen(function* () {
  const db = yield* Database;
  return yield* db.select().from(attempts);
});

describe("Signing a delivery as it is handed out, on SQLite", () => {
  it.effect(
    "a dispatcher's job carries ours, which verifies with the secret revealed",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const id = yield* receive([billing]);
        yield* TestClock.adjust("10 seconds");

        const job = jobOf(yield* claimed(id));
        const secret = yield* revealed("billing");

        expect(job.headers["webhook-id"]).toBe(id);
        expect(job.headers["webhook-timestamp"]).toBe(
          String(startSeconds + 10),
        );
        expect(job.headers["webhook-signature"]).toBe(
          standardSignature(secret, id, startSeconds + 10),
        );
        // Not checked: nothing said of it, and the forwarded headers stay.
        expect(job.headers["x-durablehooks-verified"]).toBeUndefined();
        expect(job.headers["x-signature"]).toBe("abc");
        expect(job.headers["x-durablehooks-delivery-id"]).toBe(id);
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "the first hand-out makes the destination's secret, once, and logs it",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const first = yield* receive([billing]);
        const second = yield* receive([billing]);

        // Both at once: each reads no secret before either makes one.
        const jobs = yield* Effect.all([claimed(first), claimed(second)], {
          concurrency: "unbounded",
        });
        const secret = yield* revealed("billing");

        for (const [index, id] of [first, second].entries()) {
          const job = jobOf(jobs[index] ?? Option.none());
          expect(job.headers["webhook-signature"]).toBe(
            standardSignature(secret, id, startSeconds),
          );
        }
        const db = yield* Database;
        expect(yield* db.select().from(secretsTable)).toHaveLength(1);
        expect((yield* logged).filter((kind) => kind === "SecretSet")).toEqual([
          "SecretSet",
        ]);
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect("a machine's job carries the same headers", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const id = yield* receive([mine]);
      const deliveries = yield* Deliveries;

      const job = jobOf(yield* deliveries.take);
      const secret = yield* revealed("mine");

      expect(job.deliveryId).toBe(id);
      expect(job.headers["webhook-id"]).toBe(id);
      expect(job.headers["webhook-signature"]).toBe(
        standardSignature(secret, id, startSeconds),
      );
    }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "a request verified as Stripe goes with a Stripe signature made now, on every attempt",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const routing = yield* Routing;
        const secrets = yield* Secrets;
        const deliveries = yield* Deliveries;
        yield* routing.apply({ environmentId, definition: stripeVerifies });
        yield* secrets.setSource({
          environmentId,
          name: "stripe",
          secret: SigningSecret.make(stripeSecret),
          keepPreviousSeconds: 0,
          setBy: "usr_owner",
        });
        const id = yield* receive([billing], {
          headers: { "stripe-signature": stripeHeader(startSeconds - 60) },
          verification: verifiedAsStripe,
        });

        yield* TestClock.adjust("1 minute");
        const job = jobOf(yield* claimed(id));
        expect(job.headers["stripe-signature"]).toBe(
          stripeHeader(startSeconds + 60),
        );
        expect(job.headers["x-durablehooks-verified"]).toBe("true");

        // Replayed an hour later, it is made fresh again, under the same id.
        yield* deliveries.recordAttempt(
          {
            deliveryId: id,
            claimId: job.claimId,
            startedAt: yield* DateTime.now,
            durationMillis: 5,
            outcome: new Responded({
              status: 500,
              contentType: null,
              bodyExcerpt: new Uint8Array(0),
            }),
          },
          "dispatch",
        );
        yield* TestClock.adjust("1 hour");
        yield* Effect.flatMap(Effect.service(Replays), (replays) =>
          replays.replay(id),
        );
        const again = jobOf(yield* claimed(id));
        expect(again.headers["stripe-signature"]).toBe(
          stripeHeader(startSeconds + 3660),
        );
        expect(again.headers["webhook-id"]).toBe(id);
        expect(again.headers["webhook-timestamp"]).toBe(
          String(startSeconds + 3660),
        );
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "a key that cannot be read: nothing is handed out, claimed or recorded, and it goes once the key is back",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const key = yield* TestSecretsKey;
        const reads = yield* DeliveryReads;
        const deliveries = yield* Deliveries;
        const id = yield* receive([billing]);
        const machine = yield* receive([mine]);
        yield* Ref.set(key.readable, false);

        const refused = yield* Effect.flip(claimed(id));
        expect(refused).toMatchObject({
          _tag: "SigningUnavailable",
          deliveryId: id,
        });
        const taken = yield* Effect.flip(deliveries.take);
        expect(taken._tag).toBe("SigningUnavailable");

        for (const each of [id, machine]) {
          const { delivery } = yield* reads.get(each);
          expect(delivery.status).toBe("pending");
          expect(delivery.claimedUntil).toBeNull();
          expect(delivery.attemptCount).toBe(0);
          expect(delivery.isClaimable(yield* DateTime.now)).toBe(true);
        }
        expect(yield* attemptRows).toEqual([]);

        yield* Ref.set(key.readable, true);
        const job = jobOf(yield* claimed(id));
        expect(job.headers["webhook-id"]).toBe(id);
        expect(jobOf(yield* deliveries.take).deliveryId).toBe(machine);
      }).pipe(Effect.provide(SignedTestLayer)),
  );
});

describe("A hand-out while signing is waited on, on SQLite", () => {
  it.effect(
    "signing that fails leaves the delivery as it was, and writes nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const signing = yield* TestSigning;
        const reads = yield* DeliveryReads;
        const id = yield* receive([billing]);
        const before = (yield* reads.get(id)).delivery;
        const loggedBefore = yield* logged;
        yield* Ref.set(signing.broken, true);

        const refused = yield* Effect.flip(claimed(id));

        expect(refused._tag).toBe("SigningUnavailable");
        expect((yield* reads.get(id)).delivery).toEqual(before);
        expect(yield* logged).toEqual(loggedBefore);
        expect(yield* attemptRows).toEqual([]);

        yield* Ref.set(signing.broken, false);
        yield* Ref.set(signing.headers, { "webhook-id": id });
        const job = jobOf(yield* claimed(id));
        expect(job.headers["webhook-id"]).toBe(id);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a claim that lands while signing is waited on wins, and the first gets nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const signing = yield* TestSigning;
        const deliveries = yield* Deliveries;
        const id = yield* receive([billing]);
        const inner = yield* Ref.make(Option.none<DispatchJob>());
        yield* Ref.set(
          signing.meanwhile,
          deliveries.claim(id).pipe(
            Effect.flatMap((job) => Ref.set(inner, job)),
            Effect.orDie,
          ),
        );

        const outer = yield* claimed(id);

        expect(Option.isSome(yield* Ref.get(inner))).toBe(true);
        expect(Option.isNone(outer)).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a claim's hold starts when it is written, however long signing took",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const signing = yield* TestSigning;
        const reads = yield* DeliveryReads;
        const id = yield* receive([billing]);
        // Signing outlasts a claim's whole hold.
        yield* Ref.set(signing.meanwhile, TestClock.adjust("100 seconds"));

        expect(Option.isSome(yield* claimed(id))).toBe(true);

        const { delivery } = yield* reads.get(id);
        expect(delivery.isClaimable(yield* DateTime.now)).toBe(false);
        expect(Option.isNone(yield* claimed(id))).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine's delivery whose hour ends while it is signed is not handed out",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const signing = yield* TestSigning;
        const deliveries = yield* Deliveries;
        const reads = yield* DeliveryReads;
        const id = yield* receive([mine]);
        // It may be taken now; by the time it is signed, its hour is over.
        yield* TestClock.adjust("59 minutes");
        yield* Ref.set(signing.meanwhile, TestClock.adjust("2 minutes"));

        expect(Option.isNone(yield* deliveries.take)).toBe(true);

        const { delivery } = yield* reads.get(id);
        expect(delivery.claimedUntil).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("two hand-outs of one delivery at once give one job", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const signing = yield* TestSigning;
      const id = yield* receive([billing]);
      // Each yields while it is signed, so both read before either claims.
      yield* Ref.set(signing.meanwhile, Effect.yieldNow);

      const jobs = yield* Effect.all([claimed(id), claimed(id)], {
        concurrency: "unbounded",
      });

      expect(jobs.filter(Option.isSome)).toHaveLength(1);
      expect(yield* Ref.get(signing.asked)).toBe(2);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine that loses the oldest to another hand-out is given the next",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const signing = yield* TestSigning;
        const deliveries = yield* Deliveries;
        const first = yield* receive([mine]);
        yield* TestClock.adjust("1 second");
        const second = yield* receive([mine]);
        const inner = yield* Ref.make(Option.none<DispatchJob>());
        yield* Ref.set(
          signing.meanwhile,
          deliveries.take.pipe(
            Effect.flatMap((job) => Ref.set(inner, job)),
            Effect.orDie,
          ),
        );

        const outer = jobOf(yield* deliveries.take);

        expect(jobOf(yield* Ref.get(inner)).deliveryId).toBe(first);
        expect(outer.deliveryId).toBe(second);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a refused listener cannot release the job claimed during authorization",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const deliveries = yield* Deliveries;
        const id = yield* receive([mine]);
        const refused = yield* deliveries
          .takeForListener(
            false,
            Effect.gen(function* () {
              expect(jobOf(yield* deliveries.take).deliveryId).toBe(id);
              return yield* Effect.fail("refused" as const);
            }),
          )
          .pipe(Effect.flip);
        expect(refused).toBe("refused");
        expect(Option.isNone(yield* deliveries.take)).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a pause while signing is waited on hands nothing out", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const signing = yield* TestSigning;
      const reads = yield* DeliveryReads;
      const pauses = yield* Pauses;
      const id = yield* receive([billing]);
      yield* Ref.set(
        signing.meanwhile,
        pauses.pause.pipe(Effect.orDie, Effect.asVoid),
      );

      const job = yield* claimed(id);

      expect(Option.isNone(job)).toBe(true);
      expect((yield* reads.get(id)).delivery.claimedUntil).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("the signing headers are set over the forwarded ones", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const signing = yield* TestSigning;
      const id = yield* receive([billing], {
        headers: { "webhook-id": "msg_sender", "x-signature": "abc" },
      });
      yield* Ref.set(signing.headers, { "webhook-id": "msg_signed" });

      const job = jobOf(yield* claimed(id));

      expect(job.headers["webhook-id"]).toBe("msg_signed");
      expect(job.headers["x-signature"]).toBe("abc");
    }).pipe(Effect.provide(TestLayer)),
  );
});

for (const refreshed of [
  { queuedVersion: 2, queuedSubscribers: ["team.main"] },
  { queuedVersion: 1, queuedSubscribers: ["team.main", "team.other"] },
]) {
  it.effect(
    "request replay during signing supersedes a claim with stale routing " +
      JSON.stringify(refreshed),
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const signing = yield* TestSigning;
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const id = yield* receive([
          { ...billing, queuedVersion: 1, queuedSubscribers: ["team.main"] },
        ]);
        const { delivery } = yield* reads.get(id);
        yield* Ref.set(
          signing.meanwhile,
          replays
            .replayRequest({
              id: delivery.requestId,
              targets: [{ ...billing, ...refreshed }],
            })
            .pipe(Effect.orDie, Effect.asVoid),
        );
        expect(Option.isNone(yield* claimed(id))).toBe(true);
        expect(jobOf(yield* claimed(id))).toMatchObject(refreshed);
      }).pipe(Effect.provide(TestLayer)),
  );
}
