/**
 * A request's timeline read back from SQLite in memory (`Timelines`), as
 * the use cases wrote it: the stages and lanes of a webhook delivered
 * after a retry and of one a machine never took, who asked for a replay
 * and a check made again, and one attempt read whole, with what its
 * hand-out sent and the headers that came back. Then what is newly kept,
 * on the rows already written: the hand-out's summary on the delivery,
 * taken by the attempt it comes to, and with real signing, a signature
 * described and never its value. And the change log read by subject, a
 * hundred identifiers at a time.
 */
import { createHmac } from "node:crypto";
import { describe, expect } from "bun:test";
import { AttemptNotFound } from "@durablehooks/delivery/application/AttemptNotFound";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Rechecks } from "@durablehooks/delivery/application/Rechecks";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import { Timelines } from "@durablehooks/delivery/application/Timelines";
import { keptHeaders, Responded } from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Step } from "@durablehooks/delivery/domain/RequestTimeline";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { Routing } from "@durablehooks/routing/application/Routing";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Option, Redacted, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import * as ChangeLog from "../src/ChangeLog.ts";
import { Database } from "../src/Database.ts";
import { deliveries as deliveriesTable } from "../src/schema.ts";
import {
  environmentId,
  receiveInput,
  SignedTestLayer,
  TestLayer,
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

const start = Date.UTC(2026, 11, 1, 12, 0, 0);
const at = (ms: number) => DateTime.makeUnsafe(start + ms);

const verified = new Verification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: {},
});
const noMatch = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: {},
});

const answered = (status: number, headers?: Record<string, string>) =>
  new Responded({
    status,
    contentType: "application/json",
    bodyExcerpt: new TextEncoder().encode('{"ok":false}'),
    ...(headers === undefined
      ? {}
      : { headers: keptHeaders(Object.entries(headers)) }),
  });

const jobOf = (job: Option.Option<DispatchJob>) => {
  if (Option.isNone(job)) {
    throw new Error("nothing was handed out");
  }
  return job.value;
};

/** Hands a dispatcher's delivery out, and reports how its send went. */
const sendOnce = (id: DeliveryId, outcome: Responded, duration = 120) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    const job = jobOf(yield* deliveries.claim(id));
    yield* deliveries.recordAttempt(
      {
        deliveryId: id,
        claimId: job.claimId,
        startedAt: yield* DateTime.now,
        durationMillis: duration,
        outcome,
      },
      "dispatch",
    );
    return job;
  });

const attemptIds = (id: DeliveryId) =>
  Effect.map(
    Effect.flatMap(Effect.service(DeliveryReads), (reads) => reads.get(id)),
    (detail) => detail.attempts.map((attempt) => attempt.id),
  );

const tags = (steps: ReadonlyArray<Step> | undefined) =>
  (steps ?? []).map((step) =>
    step._tag === "Waited" ? `Waited ${step.reason}` : step._tag,
  );

describe("a request's timeline, read back", () => {
  it.effect(
    "a webhook delivered after a retry, beside one waiting for a machine",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const requests = yield* Requests;
        const timelines = yield* Timelines;
        const received = yield* requests.receive(
          receiveInput({ targets: [billing, mine], verification: verified }),
        );
        const [toBilling] = received.deliveries;
        if (toBilling === undefined) throw new Error("no delivery");

        yield* sendOnce(toBilling, answered(503));
        yield* TestClock.adjust("40 seconds");
        yield* sendOnce(toBilling, answered(200));

        const timeline = yield* timelines.read(received.request.id);

        expect(timeline.request.id).toBe(received.request.id);
        expect(
          timeline.stages.map((stage) => [stage._tag, stage.state]),
        ).toEqual([
          ["Received", "done"],
          ["Verify", "done"],
          ["Route", "done"],
          ["Deliver", "waiting"],
        ]);
        const [lane, machine] = timeline.lanes;
        expect(lane?.destination).toBe("billing");
        expect(tags(lane?.steps)).toEqual([
          "Attempt",
          "Waited retry",
          "Attempt",
        ]);
        expect(lane?.steps[0]).toMatchObject({
          _tag: "Attempt",
          number: 1,
          status: 503,
          startedAt: at(0),
          durationMillis: 120,
          url: billing.url,
        });
        expect(machine?.destination).toBe("mine");
        expect(machine?.steps).toEqual([
          { _tag: "Waited", reason: "machine", from: at(0), to: null },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a request that does not exist is not found", () =>
    Effect.gen(function* () {
      const timelines = yield* Timelines;
      const missing = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
      const failed = yield* Effect.flip(timelines.read(missing));
      expect(failed).toEqual(new RequestNotFound({ id: missing }));
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine's delivery no machine took ends, and its give-up sent nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const requests = yield* Requests;
        const sweep = yield* Sweep;
        const timelines = yield* Timelines;
        const received = yield* requests.receive(
          receiveInput({ targets: [mine] }),
        );
        const [id] = received.deliveries;
        if (id === undefined) throw new Error("no delivery");

        yield* TestClock.adjust("61 minutes");
        yield* sweep.run;

        const timeline = yield* timelines.read(received.request.id);
        expect(tags(timeline.lanes[0]?.steps)).toEqual([
          "Waited machine",
          "Ended",
        ]);
        expect(timeline.lanes[0]?.steps[1]).toMatchObject({
          reason: "noMachineListening",
          attempts: 0,
        });
        const [attemptId] = yield* attemptIds(id);
        if (attemptId === undefined) throw new Error("no attempt");
        const detail = yield* timelines.attempt(id, attemptId);
        expect(detail.sent).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a replay and a check made again say who asked", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const requests = yield* Requests;
      const replays = yield* Replays;
      const rechecks = yield* Rechecks;
      const timelines = yield* Timelines;

      const delivered = yield* requests.receive(
        receiveInput({ targets: [billing] }),
      );
      const [id] = delivered.deliveries;
      if (id === undefined) throw new Error("no delivery");
      yield* sendOnce(id, answered(200));
      yield* TestClock.adjust("1 hour");
      yield* replays.replay(id, "usr_sam");

      const held = yield* requests.receive(
        receiveInput({ targets: [billing], verification: noMatch }),
      );
      yield* TestClock.adjust("5 minutes");
      yield* rechecks.checkAgain(
        held.request.id,
        () => Effect.succeed({ verification: verified, targets: [billing] }),
        "key_ci",
      );

      const replayed = yield* timelines.read(delivered.request.id);
      expect(replayed.lanes[0]?.steps).toContainEqual({
        _tag: "Replayed",
        at: at(60 * 60 * 1000),
        by: "usr_sam",
      });

      const checked = yield* timelines.read(held.request.id);
      const verify = checked.stages.find((stage) => stage._tag === "Verify");
      expect(verify).toMatchObject({
        state: "done",
        checks: [
          { kind: "arrival", verification: noMatch },
          { kind: "again", outcome: "verified", by: "key_ci" },
        ],
      });
      const route = checked.stages.find((stage) => stage._tag === "Route");
      expect(route).toMatchObject({
        state: "done",
        destinations: [{ destination: "billing", by: "check" }],
      });
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("what made each destination, read back", () => {
  it.effect(
    "routed as it arrived, and a destination a replay added since",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const requests = yield* Requests;
        const replays = yield* Replays;
        const timelines = yield* Timelines;
        const received = yield* requests.receive(
          receiveInput({ targets: [billing] }),
        );
        const [id] = received.deliveries;
        if (id === undefined) throw new Error("no delivery");
        // Still owed when it is replayed: the replay writes no event of
        // its own before the delivery it adds.
        yield* TestClock.adjust("1 minute");
        yield* replays.replayRequest({
          id: received.request.id,
          targets: [billing, { ...billing, destination: "audit" }],
        });

        const timeline = yield* timelines.read(received.request.id);
        const route = timeline.stages.find((stage) => stage._tag === "Route");
        expect(route).toMatchObject({
          state: "done",
          destinations: [
            { destination: "billing", by: "arrival" },
            { destination: "audit", by: "replay" },
          ],
        });
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("an attempt read whole", () => {
  it.effect(
    "says what its hand-out added and forwarded, and what came back",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const signing = yield* TestSigning;
        const requests = yield* Requests;
        const timelines = yield* Timelines;
        yield* Ref.set(signing.headers, { "x-durablehooks-verified": "true" });
        const received = yield* requests.receive(
          receiveInput({ targets: [billing], verification: verified }),
        );
        const [id] = received.deliveries;
        if (id === undefined) throw new Error("no delivery");

        yield* sendOnce(
          id,
          answered(503, {
            "retry-after": "120",
            "set-cookie": "session=secret",
          }),
        );
        const [attemptId] = yield* attemptIds(id);
        if (attemptId === undefined) throw new Error("no attempt");

        const detail = yield* timelines.attempt(id, attemptId);
        expect(detail.sent).toEqual({
          added: [
            {
              _tag: "Shown",
              name: "x-durablehooks-request-id",
              value: received.request.id,
            },
            { _tag: "Shown", name: "x-durablehooks-delivery-id", value: id },
            { _tag: "Shown", name: "x-durablehooks-attempt", value: "1" },
            { _tag: "Shown", name: "x-durablehooks-verified", value: "true" },
          ],
          forwarded: ["content-type", "x-signature"],
        });
        expect(
          detail.attempt.outcome._tag === "Responded" &&
            detail.attempt.outcome.headers,
        ).toEqual({
          headers: [
            { name: "retry-after", value: "120" },
            { name: "set-cookie", value: null },
          ],
          cut: false,
        });

        // A list of attempts leaves the response's headers out.
        const reads = yield* DeliveryReads;
        const listed = (yield* reads.get(id)).attempts[0];
        expect(
          listed?.outcome._tag === "Responded" && listed.outcome.headers,
        ).toBeUndefined();

        // The delivery holds the summary no longer: its attempt took it.
        const db = yield* Database;
        const [row] = yield* db
          .select({ handedOut: deliveriesTable.handedOutHeaders })
          .from(deliveriesTable)
          .where(eq(deliveriesTable.id, id));
        expect(row?.handedOut).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("each attempt keeps its own hand-out's number", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const requests = yield* Requests;
      const timelines = yield* Timelines;
      const received = yield* requests.receive(
        receiveInput({ targets: [billing] }),
      );
      const [id] = received.deliveries;
      if (id === undefined) throw new Error("no delivery");
      yield* sendOnce(id, answered(500));
      yield* TestClock.adjust("40 seconds");
      yield* sendOnce(id, answered(200));

      const [first, second] = yield* attemptIds(id);
      if (first === undefined || second === undefined) {
        throw new Error("two attempts were not made");
      }
      const attemptHeader = (sent: typeof detail.sent) =>
        sent?.added.find((header) => header.name === "x-durablehooks-attempt");
      const detail = yield* timelines.attempt(id, first);
      expect(attemptHeader(detail.sent)).toMatchObject({ value: "1" });
      expect(
        attemptHeader((yield* timelines.attempt(id, second)).sent),
      ).toMatchObject({ value: "2" });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a machine's attempt keeps what its take sent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const requests = yield* Requests;
      const deliveries = yield* Deliveries;
      const timelines = yield* Timelines;
      const received = yield* requests.receive(
        receiveInput({ targets: [mine], test: true }),
      );
      const [id] = received.deliveries;
      if (id === undefined) throw new Error("no delivery");

      const job = jobOf(yield* deliveries.take);
      yield* deliveries.recordAttempt(
        {
          deliveryId: id,
          claimId: job.claimId,
          startedAt: yield* DateTime.now,
          durationMillis: 30,
          outcome: answered(200),
        },
        "listen",
      );

      const [attemptId] = yield* attemptIds(id);
      if (attemptId === undefined) throw new Error("no attempt");
      const detail = yield* timelines.attempt(id, attemptId);
      expect(detail.sent?.added).toContainEqual({
        _tag: "Shown",
        name: "x-durablehooks-test",
        value: "true",
      });
      // Reported by a `dh listen` that kept no headers: none are said.
      expect(
        detail.attempt.outcome._tag === "Responded" &&
          detail.attempt.outcome.headers,
      ).toBeUndefined();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine's response headers are kept as the rule keeps them, whatever it reported",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const requests = yield* Requests;
        const deliveries = yield* Deliveries;
        const timelines = yield* Timelines;
        const received = yield* requests.receive(
          receiveInput({ targets: [mine] }),
        );
        const [id] = received.deliveries;
        if (id === undefined) throw new Error("no delivery");

        const job = jobOf(yield* deliveries.take);
        // What a client of the relay may send: more headers than are kept,
        // a cookie's value, and no word that anything was left out.
        yield* deliveries.recordAttempt(
          {
            deliveryId: id,
            claimId: job.claimId,
            startedAt: yield* DateTime.now,
            durationMillis: 30,
            outcome: new Responded({
              status: 200,
              contentType: null,
              bodyExcerpt: new Uint8Array(),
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
          },
          "listen",
        );

        const [attemptId] = yield* attemptIds(id);
        if (attemptId === undefined) throw new Error("no attempt");
        const { outcome } = (yield* timelines.attempt(id, attemptId)).attempt;
        if (outcome._tag !== "Responded" || outcome.headers === undefined) {
          throw new Error("no headers kept");
        }
        expect(outcome.headers.headers).toHaveLength(50);
        expect(outcome.headers.headers[0]).toEqual({
          name: "set-cookie",
          value: null,
        });
        expect(outcome.headers.cut).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("an attempt of another delivery, or of none, is not found", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const requests = yield* Requests;
      const timelines = yield* Timelines;
      const received = yield* requests.receive(
        receiveInput({ targets: [billing, { ...billing, destination: "b" }] }),
      );
      const [one, other] = received.deliveries;
      if (one === undefined || other === undefined) {
        throw new Error("no deliveries");
      }
      yield* sendOnce(one, answered(200));
      const [attemptId] = yield* attemptIds(one);
      if (attemptId === undefined) throw new Error("no attempt");

      expect(yield* Effect.flip(timelines.attempt(other, attemptId))).toEqual(
        new AttemptNotFound({ deliveryId: other, id: attemptId }),
      );
      const none = AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
      expect(yield* Effect.flip(timelines.attempt(one, none))).toEqual(
        new AttemptNotFound({ deliveryId: one, id: none }),
      );
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("what a signed hand-out sent", () => {
  const stripeSecret = "whsec_stripe_endpoint_secret_9c1e";
  const body = '{"type":"payment_intent.succeeded"}';
  const stripeHeader = (seconds: number) =>
    `t=${seconds},v1=${createHmac("sha256", stripeSecret)
      .update(`${seconds}.${body}`)
      .digest("hex")}`;

  it.effect(
    "describes each signature by who made it, and never carries its value",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const routing = yield* Routing;
        const secrets = yield* Secrets;
        const requests = yield* Requests;
        const timelines = yield* Timelines;
        yield* routing.apply({
          environmentId,
          definition: Schema.decodeUnknownSync(RoutingDefinition)({
            sources: { stripe: { verify: "stripe" } },
            destinations: { billing: { url: billing.url } },
            connections: [{ source: "stripe", destination: "billing" }],
          }),
        });
        yield* secrets.setSource({
          environmentId,
          name: "stripe",
          secret: SigningSecret.make(stripeSecret),
          keepPreviousSeconds: 0,
          setBy: "usr_owner",
        });
        const received = yield* requests.receive(
          receiveInput({
            targets: [billing],
            body: new TextEncoder().encode(body),
            headers: { "stripe-signature": stripeHeader(start / 1000 - 60) },
            verification: verified,
          }),
        );
        const [id] = received.deliveries;
        if (id === undefined) throw new Error("no delivery");

        yield* TestClock.adjust("1 minute");
        const job = yield* sendOnce(id, answered(200));
        const destination = Redacted.value(
          (yield* secrets.revealDestination({
            environmentId,
            name: "billing",
            setBy: "usr_owner",
          })).secret,
        );

        const [attemptId] = yield* attemptIds(id);
        if (attemptId === undefined) throw new Error("no attempt");
        const sent = (yield* timelines.attempt(id, attemptId)).sent;

        expect(
          sent?.added.filter((header) => header._tag === "Signature"),
        ).toEqual([
          {
            _tag: "Signature",
            name: "stripe-signature",
            signers: [
              {
                _tag: "Fresh",
                scheme: "stripe",
                secrets: [{ lastFour: "9c1e", standing: "current" }],
              },
            ],
          },
          {
            _tag: "Signature",
            name: "webhook-signature",
            signers: [
              {
                _tag: "Ours",
                secrets: [
                  { lastFour: destination.slice(-4), standing: "current" },
                ],
              },
            ],
          },
        ]);
        expect(sent?.added).toContainEqual({
          _tag: "Shown",
          name: "webhook-id",
          value: id,
        });
        expect(sent?.added).toContainEqual({
          _tag: "Shown",
          name: "x-durablehooks-verified",
          value: "true",
        });
        // Neither signature, nor any part of one, is kept.
        const kept = JSON.stringify(sent);
        for (const name of ["stripe-signature", "webhook-signature"]) {
          const value = job.headers[name] ?? "";
          expect(value).not.toBe("");
          for (const part of value
            .split(/[ ,=]/)
            .filter((p) => p.length > 12)) {
            expect(kept).not.toContain(part);
          }
        }
        expect(sent?.forwarded).not.toContain("stripe-signature");
      }).pipe(Effect.provide(SignedTestLayer)),
  );
});

describe("the change log, read by subject", () => {
  it.effect(
    "reads the rows of any number of subjects, oldest first, a hundred at a time",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const requests = yield* Requests;
        const received = yield* Effect.forEach([1, 2, 3], () =>
          requests.receive(receiveInput({ targets: [billing] })),
        );
        const strangers = Array.from(
          { length: 250 },
          (_, index) => `req_${String(index).padStart(26, "0")}`,
        );
        const subjects = [
          ...strangers.slice(0, 120),
          received[2]!.request.id,
          ...strangers.slice(120),
          received[0]!.deliveries[0]!,
          received[0]!.request.id,
        ];

        const rows = yield* ChangeLog.forSubjects(subjects);

        expect(rows.map((row) => [row.kind, row.subjectId])).toEqual([
          ["RequestReceived", received[0]!.request.id],
          ["DeliveryCreated", received[0]!.deliveries[0]!],
          ["RequestReceived", received[2]!.request.id],
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );
});
