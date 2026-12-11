/**
 * A request's timeline, folded from what is kept: every row of the two
 * tables in docs/timeline.md ("The stages" and "A delivery's lane"), and
 * the stories the mockup draws. Each delivery's history is made by the
 * domain's own rules (`Delivery.afterAttempt`, `replayed`, `resumed`) and
 * its events by their own constructors, so the fold is read against data
 * the use cases would have written.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Duration } from "effect";
import {
  Attempt,
  type AttemptOutcome,
  keptHeaders,
  Responded,
  TimedOut,
  Unreachable,
} from "../src/domain/Attempt.ts";
import { AttemptId } from "../src/domain/AttemptId.ts";
import {
  Delivery,
  type DeliveryTarget,
  machineDidNotTake,
  noMachineListening,
  notSent,
} from "../src/domain/Delivery.ts";
import {
  AttemptRecorded,
  DeliveryCancelled,
  DeliveryCreated,
  type DeliveryEvent,
  DeliveryOfferedToMachine,
  DeliveryReplayed,
  DeliveryRequeued,
  DeliveryResumed,
  DeliveryRetargeted,
  DeliveryWaitingForMachine,
  RequestCheckedAgain,
  RequestReceived,
} from "../src/domain/DeliveryEvent.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import { ReceivedRequest } from "../src/domain/ReceivedRequest.ts";
import { RequestId } from "../src/domain/RequestId.ts";
import {
  fold,
  type Lane,
  maxFirstAttempts,
  maxLastAttempts,
  type RequestTimeline,
  type Stage,
  type Step,
} from "../src/domain/RequestTimeline.ts";
import { Verification } from "../src/domain/Verification.ts";

const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;
const at = (ms: number) => DateTime.makeUnsafe(T0 + ms);

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

/** Identifiers that sort in the order they are made. */
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let made = 0;
const ulid = () => {
  made += 1;
  let n = made;
  let tail = "";
  for (let digit = 0; digit < 4; digit++) {
    tail = alphabet.charAt(n % 32) + tail;
    n = Math.floor(n / 32);
  }
  return `01JDK3V8Q2Z5X7W9B4N6M0${tail}`;
};

const verified = new Verification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: { steps: [] },
});
const noMatch = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: { steps: [] },
});
const reported = new Verification({ ...noMatch, mode: "report" });

const requestWith = (
  verification: Verification | null = null,
  test = false,
): ReceivedRequest =>
  new ReceivedRequest({
    id: requestId,
    environmentId,
    receivedAt: at(0),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode("{}"),
    verification,
    test,
  });

const ok = (status = 200) =>
  new Responded({ status, contentType: null, bodyExcerpt: new Uint8Array() });
const timedOut = new TimedOut({ afterMillis: 30 * S });

/** The waits the mockup's failing destination is retried on. */
const waits = [30 * S, 5 * M, 30 * M, 2 * H, 8 * H].map((ms) =>
  Duration.millis(ms),
);

/**
 * One delivery's history, made as the use cases make it: each change by
 * the delivery's own rules, and the event each writes.
 */
const history = (
  destination: string,
  options: {
    readonly via?: DeliveryTarget["via"];
    readonly createdAt?: number;
    readonly waits?: ReadonlyArray<Duration.Duration>;
  } = {},
) => {
  const created = Delivery.create({
    id: DeliveryId.make(`dlv_${ulid()}`),
    environmentId,
    requestId,
    source: "stripe",
    target: {
      destination,
      url: `https://${destination}.example.com/hooks`,
      timeoutSeconds: 30,
      via: options.via ?? "dispatch",
    },
    at: at(options.createdAt ?? 0),
  });
  const retry = { waits: options.waits ?? waits, draw: 0 };
  let delivery = created;
  const attempts: Array<Attempt> = [];
  const events: Array<DeliveryEvent> = [DeliveryCreated.of(created)];
  const self = {
    get delivery() {
      return delivery;
    },
    attempts,
    events,
    /** An attempt that started at `start` and took `duration`. */
    attempt(start: number, duration: number, outcome: AttemptOutcome) {
      const attempt = new Attempt({
        id: AttemptId.make(`att_${ulid()}`),
        deliveryId: delivery.id,
        number: delivery.attemptCount + 1,
        url: delivery.url,
        startedAt: at(start),
        durationMillis: duration,
        outcome,
      });
      const end = at(start + duration);
      delivery = delivery.afterAttempt(attempt, end, retry);
      attempts.push(attempt);
      events.push(AttemptRecorded.of(delivery, attempt, end));
      return self;
    },
    replay(when: number, by?: string) {
      const before = delivery;
      delivery = delivery.replayed(at(when));
      events.push(DeliveryReplayed.of(before, delivery, at(when), by));
      return self;
    },
    cancel(when: number, by?: string) {
      const before = delivery;
      delivery = delivery.cancelled(at(when));
      events.push(DeliveryCancelled.of(before, at(when), by));
      return self;
    },
    retarget(when: number, url: string) {
      const before = delivery;
      delivery = delivery.retargeted({ url, timeoutSeconds: 30 });
      events.push(DeliveryRetargeted.of(before, delivery, at(when)));
      return self;
    },
    resume(when: number) {
      delivery = delivery.resumed(at(when));
      events.push(DeliveryResumed.of(delivery, at(when)));
      return self;
    },
    /** What the sweep writes, which is how we work and never a step. */
    swept(when: number) {
      events.push(
        DeliveryRequeued.of(delivery, at(when)),
        DeliveryWaitingForMachine.of(delivery, at(when + H), at(when)),
        DeliveryOfferedToMachine.of(delivery, at(when + M), at(when)),
      );
      return self;
    },
    claimed(when: number) {
      delivery = delivery.claimed(at(when));
      return self;
    },
  };
  return self;
};

type History = ReturnType<typeof history>;

const timelineOf = (
  request: ReceivedRequest,
  lanes: ReadonlyArray<History>,
  options: {
    readonly before?: ReadonlyArray<DeliveryEvent>;
    readonly pausedSince?: number;
  } = {},
): RequestTimeline =>
  fold({
    request: request.summary,
    deliveries: lanes.map((lane) => ({
      delivery: lane.delivery,
      attempts: lane.attempts,
    })),
    events: logged(request, lanes, options.before ?? []),
    pausedSince:
      options.pausedSince === undefined ? null : at(options.pausedSince),
  });

/**
 * The events in the order the log has them: each lane's own in its order,
 * and each delivery's creation in the write that made it, after the last
 * event of its moment or before (the arrival's, a check's, or whatever a
 * replay came after).
 */
const logged = (
  request: ReceivedRequest,
  lanes: ReadonlyArray<History>,
  before: ReadonlyArray<DeliveryEvent>,
): Array<DeliveryEvent> => {
  const events: Array<DeliveryEvent> = [
    RequestReceived.of(request),
    ...before,
    ...lanes.flatMap((lane) =>
      lane.events.filter((event) => event._tag !== "DeliveryCreated"),
    ),
  ];
  for (const created of lanes.flatMap((lane) =>
    lane.events.filter((event) => event._tag === "DeliveryCreated"),
  )) {
    let after = events.length - 1;
    while (
      after >= 0 &&
      DateTime.isGreaterThan(
        events[after]?.occurredAt ?? created.occurredAt,
        created.occurredAt,
      )
    ) {
      after -= 1;
    }
    events.splice(after + 1, 0, created);
  }
  return events;
};

const stage = <Tag extends Stage["_tag"]>(
  timeline: RequestTimeline,
  tag: Tag,
): Extract<Stage, { readonly _tag: Tag }> => {
  const found = timeline.stages.find((one) => one._tag === tag);
  if (found === undefined) throw new Error(`no ${tag} stage`);
  return found as Extract<Stage, { readonly _tag: Tag }>;
};

/** A lane's steps, each as a short line, to read a whole lane at a glance. */
const said = (lane: Lane | undefined): Array<string> =>
  (lane?.steps ?? []).map((step: Step) => {
    const ms = (time: DateTime.Utc) => DateTime.toEpochMillis(time) - T0;
    switch (step._tag) {
      case "Attempt":
        return `attempt ${step.number} at ${ms(step.startedAt)}: ${step.status ?? step.outcome}`;
      case "Waited":
        return `waited for ${step.reason} ${ms(step.from)}..${step.to === null ? "now" : ms(step.to)}`;
      case "Replayed":
        return `replayed at ${ms(step.at)} by ${step.by ?? "?"}`;
      case "Cancelled":
        return `cancelled at ${ms(step.at)} by ${step.by ?? "?"}`;
      case "Retargeted":
        return `retargeted at ${ms(step.at)} to ${step.url}`;
      case "Next":
        return `next at ${ms(step.at)}`;
      case "Ended":
        return `ended at ${ms(step.at)}: ${step.reason} ${step.attempts}`;
      case "Folded":
        return `folded ${step.attempts} ${ms(step.from)}..${ms(step.to)}`;
    }
  });

describe("the stages", () => {
  test("every stage is drawn, in order, whatever happened", () => {
    const timeline = timelineOf(requestWith(), []);
    expect(timeline.stages.map((one) => one._tag)).toEqual([
      "Received",
      "Verify",
      "Route",
      "Deliver",
    ]);
  });

  test("Received is done at the arrival, and a test event says so", () => {
    const timeline = timelineOf(requestWith(null, true), []);
    expect(stage(timeline, "Received")).toEqual({
      _tag: "Received",
      state: "done",
      at: at(0),
    });
    expect(timeline.request.test).toBe(true);
    expect(timeline.request.method).toBe("POST");
    expect(timeline.request.contentType).toBe("application/json");
  });

  test("Verify is done when verified, at the arrival, sharing its moment", () => {
    const timeline = timelineOf(requestWith(verified), [
      history("api").attempt(41, 84, ok()),
    ]);
    const verify = stage(timeline, "Verify");
    expect(verify.state).toBe("done");
    expect(verify.why).toBeNull();
    expect(verify.checks).toEqual([
      {
        at: at(0),
        kind: "arrival",
        verification: verified,
        outcome: null,
        by: null,
      },
    ]);
    // Received, Verify and Route share the arrival: no time is claimed
    // for a check nobody measured.
    expect(stage(timeline, "Route").at).toEqual(at(0));
  });

  test("Verify failed and held: Route waits, Deliver has nothing", () => {
    const timeline = timelineOf(requestWith(noMatch), []);
    expect(stage(timeline, "Verify")).toMatchObject({
      state: "failed",
      checks: [{ kind: "arrival", verification: noMatch }],
    });
    expect(stage(timeline, "Route")).toMatchObject({
      state: "waiting",
      why: "held",
      destinations: [],
    });
    expect(stage(timeline, "Deliver")).toMatchObject({
      state: "idle",
      why: "held",
    });
    expect(timeline.lanes).toEqual([]);
  });

  test("Verify failed under report: failed, and delivered anyway", () => {
    const timeline = timelineOf(requestWith(reported), [
      history("api").attempt(40, 80, ok()),
    ]);
    expect(stage(timeline, "Verify").state).toBe("failed");
    expect(stage(timeline, "Route").state).toBe("done");
    expect(stage(timeline, "Deliver").state).toBe("done");
  });

  test("Verify is idle when the source does not verify", () => {
    const timeline = timelineOf(requestWith(null), []);
    expect(stage(timeline, "Verify")).toEqual({
      _tag: "Verify",
      state: "idle",
      checks: [],
      why: "notVerified",
    });
  });

  test("Route is idle, and Deliver has nothing, with no connection", () => {
    const timeline = timelineOf(requestWith(null), []);
    expect(stage(timeline, "Route")).toEqual({
      _tag: "Route",
      state: "idle",
      at: null,
      destinations: [],
      why: "noConnection",
    });
    expect(stage(timeline, "Deliver")).toMatchObject({
      state: "idle",
      why: "unrouted",
    });
  });

  test("Route names its destinations, and those a replay added later", () => {
    const api = history("api").attempt(40, 80, ok());
    const billing = history("billing").attempt(44, 300, ok());
    const laptop = history("laptop", { createdAt: 2 * H });
    const timeline = timelineOf(requestWith(verified), [api, billing, laptop]);
    expect(stage(timeline, "Route")).toMatchObject({
      state: "done",
      at: at(0),
      destinations: [
        { destination: "api", at: at(0), by: "arrival" },
        { destination: "billing", at: at(0), by: "arrival" },
        { destination: "laptop", at: at(2 * H), by: "replay" },
      ],
    });
  });

  test("Route tells what made each destination by the log's order", () => {
    // Released at H, and in the same millisecond a replay reopened `api`
    // and added `laptop`: the replay's own event comes between.
    const request = requestWith(noMatch);
    const check = RequestCheckedAgain.of(request, null, "released", 1, at(H));
    const api = history("api", { createdAt: H });
    const laptop = history("laptop", { createdAt: H });
    const replayed = DeliveryReplayed.of(
      api.delivery,
      api.delivery.replayed(at(H)),
      at(H),
    );
    const timeline = fold({
      request: request.summary,
      deliveries: [api, laptop].map((lane) => ({
        delivery: lane.delivery,
        attempts: lane.attempts,
      })),
      events: [
        RequestReceived.of(request),
        check,
        ...api.events,
        replayed,
        ...laptop.events,
      ],
      pausedSince: null,
    });
    expect(stage(timeline, "Route").destinations).toMatchObject([
      { destination: "api", by: "check" },
      { destination: "laptop", by: "replay" },
    ]);
  });

  test("Route tells a destination whose creation is not in the log by its time", () => {
    const api = history("api").attempt(40, 80, ok());
    const laptop = history("laptop", { createdAt: 2 * H });
    const timeline = fold({
      request: requestWith().summary,
      deliveries: [api, laptop].map((lane) => ({
        delivery: lane.delivery,
        attempts: lane.attempts,
      })),
      // From before the log kept them: no `DeliveryCreated` at all.
      events: [RequestReceived.of(requestWith())],
      pausedSince: null,
    });
    expect(stage(timeline, "Route").destinations).toMatchObject([
      { destination: "api", by: "arrival" },
      { destination: "laptop", by: "replay" },
    ]);
  });

  test("Deliver is done when every delivery was delivered", () => {
    const timeline = timelineOf(requestWith(), [
      history("a").attempt(40, 80, ok()),
      history("b").attempt(40, 80, ok(202)),
      history("c").attempt(40, 80, ok(204)),
    ]);
    expect(stage(timeline, "Deliver")).toEqual({
      _tag: "Deliver",
      state: "done",
      delivered: 3,
      failed: 0,
      pending: 0,
      cancelled: 0,
      why: null,
    });
  });

  test("Deliver is idle when every delivery was cancelled, done when one was delivered", () => {
    const cancelled = timelineOf(requestWith(), [
      history("billing").attempt(44, 312, ok(503)).cancel(M),
    ]);
    expect(stage(cancelled, "Deliver")).toMatchObject({
      state: "idle",
      delivered: 0,
      failed: 0,
      pending: 0,
      cancelled: 1,
      why: null,
    });
    const mixed = timelineOf(requestWith(), [
      history("api").attempt(41, 84, ok()),
      history("billing").attempt(44, 312, ok(503)).cancel(M),
    ]);
    expect(stage(mixed, "Deliver")).toMatchObject({
      state: "done",
      delivered: 1,
      cancelled: 1,
    });
  });

  test("Deliver failed when one failed after its attempts", () => {
    const failing = history("deploys", { waits: [] }).attempt(
      40,
      30 * S,
      timedOut,
    );
    const timeline = timelineOf(requestWith(), [
      history("ci").attempt(38, 66, ok(202)),
      failing,
    ]);
    expect(stage(timeline, "Deliver")).toMatchObject({
      state: "failed",
      delivered: 1,
      failed: 1,
      pending: 0,
    });
  });

  test("Deliver waits while one is retrying", () => {
    const timeline = timelineOf(requestWith(), [
      history("api").attempt(41, 84, ok()),
      history("billing").attempt(44, 312, ok(503)),
    ]);
    expect(stage(timeline, "Deliver")).toMatchObject({
      state: "waiting",
      delivered: 1,
      pending: 1,
    });
  });
});

describe("a delivery's lane", () => {
  test("an attempt is a bar with its status, duration and where it went", () => {
    const api = history("api").attempt(41, 84, ok());
    const timeline = timelineOf(requestWith(), [api]);
    const lane = timeline.lanes[0];
    const attemptId = api.attempts[0]?.id;
    if (attemptId === undefined) throw new Error("no attempt");
    expect(lane).toMatchObject({
      destination: "api",
      via: "dispatch",
      status: "delivered",
      attempts: 1,
    });
    expect(lane?.steps).toEqual([
      {
        _tag: "Attempt",
        attemptId,
        number: 1,
        startedAt: at(41),
        durationMillis: 84,
        outcome: "Responded",
        status: 200,
        url: "https://api.example.com/hooks",
      },
    ]);
  });

  test("a timeout and a connection that failed say which", () => {
    const timeline = timelineOf(requestWith(), [
      history("a", { waits: [] }).attempt(40, 30 * S, timedOut),
      history("b", { waits: [] }).attempt(
        40,
        3,
        new Unreachable({ reason: "Connection refused" }),
      ),
    ]);
    expect(timeline.lanes.map((lane) => lane.steps[0])).toMatchObject([
      { _tag: "Attempt", outcome: "TimedOut", status: null },
      { _tag: "Attempt", outcome: "Unreachable", status: null },
    ]);
  });

  test("an attempt the dispatcher refused to make says nothing was sent", () => {
    const reason = notSent("http://10.0.0.5/hooks is not a public address.");
    const timeline = timelineOf(requestWith(), [
      history("a", { waits: [] }).attempt(40, 0, new Unreachable({ reason })),
      history("b", { waits: [] }).attempt(
        40,
        3,
        new Unreachable({ reason: "Connection refused" }),
      ),
    ]);
    expect(timeline.lanes[0]?.steps[0]).toMatchObject({
      _tag: "Attempt",
      outcome: "Unreachable",
      notSent: reason,
    });
    expect(timeline.lanes[1]?.steps[0]).not.toHaveProperty("notSent");
  });

  test("a failed attempt with a retry scheduled is followed by its wait", () => {
    const billing = history("billing")
      .attempt(44, 312, ok(503))
      .attempt(44 + 312 + 30 * S, 640, ok(500))
      .attempt(44 + 312 + 30 * S + 640 + 5 * M, 90, ok());
    const timeline = timelineOf(requestWith(), [billing]);
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 44: 503",
      `waited for retry 356..${356 + 30 * S}`,
      `attempt 2 at ${356 + 30 * S}: 500`,
      `waited for retry ${356 + 30 * S + 640}..${356 + 30 * S + 640 + 5 * M}`,
      `attempt 3 at ${356 + 30 * S + 640 + 5 * M}: 200`,
    ]);
  });

  test("a pending delivery ends in its next attempt, after its wait", () => {
    const billing = history("billing")
      .attempt(44, 312, ok(503))
      .attempt(30356, 640, ok(500));
    const timeline = timelineOf(requestWith(), [billing]);
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 44: 503",
      "waited for retry 356..30356",
      "attempt 2 at 30356: 500",
      `waited for retry 30996..${30996 + 5 * M}`,
      `next at ${30996 + 5 * M}`,
    ]);
  });

  test("a wait Retry-After asked for, longer than the schedule's, says so", () => {
    const asking = (seconds: number) =>
      new Responded({
        status: 503,
        contentType: null,
        bodyExcerpt: new Uint8Array(),
        headers: keptHeaders([["retry-after", String(seconds)]]),
      });
    // 10 minutes asked after the first (the schedule's is 30 s), then 5 s
    // asked after the second, shorter than the schedule's 5 minutes.
    const billing = history("billing")
      .attempt(44, 312, asking(600))
      .attempt(356 + 10 * M, 640, asking(5));
    const lane = timelineOf(requestWith(), [billing]).lanes[0];
    expect(said(lane)).toEqual([
      "attempt 1 at 44: 503",
      `waited for retry 356..${356 + 10 * M}`,
      `attempt 2 at ${356 + 10 * M}: 503`,
      `waited for retry ${996 + 10 * M}..${996 + 15 * M}`,
      `next at ${996 + 15 * M}`,
    ]);
    const asked = lane?.steps.map((step) =>
      "retryAfter" in step ? step._tag : null,
    );
    expect(asked).toEqual([null, "Waited", null, null, null]);

    const stillWaiting = history("billing").attempt(44, 312, asking(600));
    const next = timelineOf(requestWith(), [stillWaiting]).lanes[0]?.steps.at(
      -1,
    );
    expect(next).toMatchObject({ _tag: "Next", retryAfter: true });
  });

  test("a delivery not yet tried is owed its first attempt", () => {
    const timeline = timelineOf(requestWith(), [history("api")]);
    expect(said(timeline.lanes[0])).toEqual(["next at 0"]);
    expect(timeline.lanes[0]?.attempts).toBe(0);
  });

  test("its retries used up, the lane ends after its attempts", () => {
    const deploys = history("deploys");
    const gaps = [30 * S, 5 * M, 30 * M, 2 * H, 8 * H];
    let start = 40;
    for (let i = 0; i < 6; i++) {
      deploys.attempt(start, 30 * S, timedOut);
      start += 30 * S + (gaps[i] ?? 0);
    }
    const timeline = timelineOf(requestWith(), [deploys]);
    const steps = said(timeline.lanes[0]);
    expect(steps.filter((step) => step.startsWith("attempt"))).toHaveLength(6);
    expect(steps.filter((step) => step.startsWith("waited"))).toHaveLength(5);
    expect(steps.at(-1)).toBe(`ended at ${start - (gaps[5] ?? 0)}: attempts 6`);
    expect(timeline.lanes[0]?.status).toBe("failed");
  });

  test("a machine's delivery waiting for one waits from when it was routed", () => {
    const laptop = history("laptop", { via: "listen" }).swept(30 * S);
    const timeline = timelineOf(requestWith(), [laptop]);
    expect(said(timeline.lanes[0])).toEqual(["waited for machine 0..now"]);
  });

  test("a machine's delivery taken later shows how long it waited", () => {
    const laptop = history("laptop", { via: "listen" })
      .swept(30 * S)
      .attempt(4 * M + 12 * S, 38, ok());
    const timeline = timelineOf(requestWith(), [laptop]);
    expect(said(timeline.lanes[0])).toEqual([
      `waited for machine 0..${4 * M + 12 * S}`,
      `attempt 1 at ${4 * M + 12 * S}: 200`,
    ]);
  });

  test("a machine's delivery no machine took ends after the hour, no attempt", () => {
    const nobody = history("laptop", { via: "listen" }).attempt(
      H,
      0,
      new Unreachable({ reason: noMachineListening }),
    );
    const ignored = history("desktop", { via: "listen" }).attempt(
      H,
      0,
      new Unreachable({ reason: machineDidNotTake }),
    );
    const timeline = timelineOf(requestWith(), [nobody, ignored]);
    expect(said(timeline.lanes[0])).toEqual([
      `waited for machine 0..${H}`,
      `ended at ${H}: noMachineListening 0`,
    ]);
    expect(said(timeline.lanes[1])).toEqual([
      `waited for machine 0..${H}`,
      `ended at ${H}: machineDidNotTake 0`,
    ]);
    expect(timeline.lanes[0]?.attempts).toBe(0);
  });

  test("a machine's attempt that failed ends the lane: never retried", () => {
    const laptop = history("laptop", { via: "listen" }).attempt(
      200,
      15,
      ok(500),
    );
    const timeline = timelineOf(requestWith(), [laptop]);
    expect(said(timeline.lanes[0])).toEqual([
      "waited for machine 0..200",
      "attempt 1 at 200: 500",
      "ended at 215: attempts 1",
    ]);
  });

  test("a replay is a mark saying who asked, and the lane goes on", () => {
    const api = history("api")
      .attempt(40, 80, ok())
      .replay(D, "user_sam")
      .attempt(D + 25, 140, ok());
    const timeline = timelineOf(requestWith(), [api]);
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 200",
      `replayed at ${D} by user_sam`,
      `attempt 2 at ${D + 25}: 200`,
    ]);
  });

  test("a replay from before who asked was kept says only when", () => {
    const api = history("api").attempt(40, 80, ok()).replay(D);
    const timeline = timelineOf(requestWith(), [api]);
    expect(timeline.lanes[0]?.steps).toContainEqual({
      _tag: "Replayed",
      at: at(D),
      by: null,
    });
  });

  test("a replay brings a retry forward: its wait ends at the replay", () => {
    const billing = history("billing")
      .attempt(40, 300, ok(503))
      .replay(10 * S, "key_ci")
      .attempt(10 * S + 20, 90, ok());
    const timeline = timelineOf(requestWith(), [billing]);
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 503",
      `waited for retry 340..${10 * S}`,
      `replayed at ${10 * S} by key_ci`,
      `attempt 2 at ${10 * S + 20}: 200`,
    ]);
  });

  test("a cancel ends a retry's wait, and the lane, saying who asked", () => {
    const billing = history("billing")
      .attempt(40, 300, ok(503))
      .cancel(10 * S, "user_sam");
    const timeline = timelineOf(requestWith(), [billing]);
    expect(timeline.lanes[0]?.status).toBe("cancelled");
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 503",
      `waited for retry 340..${10 * S}`,
      `cancelled at ${10 * S} by user_sam`,
    ]);
  });

  test("a machine's delivery cancelled before any took it waited until then", () => {
    const laptop = history("laptop", { via: "listen" }).cancel(M);
    const timeline = timelineOf(requestWith(), [laptop]);
    expect(said(timeline.lanes[0])).toEqual([
      `waited for machine 0..${M}`,
      `cancelled at ${M} by ?`,
    ]);
  });

  test("a cancelled delivery replayed goes on from its cancel", () => {
    const billing = history("billing")
      .cancel(10 * S, "user_sam")
      .replay(H, "user_sam")
      .attempt(H + 20, 90, ok());
    const timeline = timelineOf(requestWith(), [billing]);
    expect(timeline.lanes[0]?.status).toBe("delivered");
    expect(said(timeline.lanes[0])).toEqual([
      `cancelled at ${10 * S} by user_sam`,
      `replayed at ${H} by user_sam`,
      `attempt 1 at ${H + 20}: 200`,
    ]);
  });

  test("a cancel while paused: the retry's wait ends at the pause, which ends at the cancel", () => {
    const billing = history("billing")
      .attempt(40, 300, ok(503))
      .cancel(10 * S);
    const timeline = timelineOf(requestWith(), [billing], {
      pausedSince: 5 * S,
    });
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 503",
      `waited for retry 340..${5 * S}`,
      `waited for paused ${5 * S}..${10 * S}`,
      `cancelled at ${10 * S} by ?`,
    ]);
  });

  test("a new URL is a mark, and each attempt says where it went", () => {
    const api = history("api")
      .attempt(40, 300, ok(503))
      .retarget(30 * S + 100, "https://new.example.com/hooks")
      .attempt(30 * S + 340, 90, ok());
    const timeline = timelineOf(requestWith(), [api]);
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 503",
      `retargeted at ${30 * S + 100} to https://new.example.com/hooks`,
      `waited for retry 340..${30 * S + 340}`,
      `attempt 2 at ${30 * S + 340}: 200`,
    ]);
    expect(
      timeline.lanes[0]?.steps.flatMap((step) =>
        step._tag === "Attempt" ? [step.url] : [],
      ),
    ).toEqual([
      "https://api.example.com/hooks",
      "https://new.example.com/hooks",
    ]);
  });

  test("queued again, offered and claimed are never steps", () => {
    const api = history("api")
      .swept(30 * S)
      .swept(M)
      .claimed(2 * M)
      .attempt(2 * M + 10, 80, ok());
    const timeline = timelineOf(requestWith(), [api]);
    expect(said(timeline.lanes[0])).toEqual([
      `attempt 1 at ${2 * M + 10}: 200`,
    ]);
  });

  test("a pause that ended shows as a wait on a machine's delivery", () => {
    const laptop = history("laptop", { via: "listen" })
      .resume(3 * H)
      .attempt(3 * H + 500, 40, ok());
    const timeline = timelineOf(requestWith(), [laptop]);
    expect(said(timeline.lanes[0])).toEqual([
      `waited for paused 0..${3 * H}`,
      `waited for machine ${3 * H}..${3 * H + 500}`,
      `attempt 1 at ${3 * H + 500}: 200`,
    ]);
  });

  test("a pause that lasts holds a pending delivery: no next attempt", () => {
    const billing = history("billing").attempt(40, 300, ok(503));
    const timeline = timelineOf(requestWith(), [billing], {
      pausedSince: 10 * S,
    });
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 503",
      `waited for retry 340..${10 * S}`,
      `waited for paused ${10 * S}..now`,
    ]);
  });

  test("a replay while paused: the retry's wait ends at the pause, which spans the replay", () => {
    const billing = history("billing")
      .attempt(40, 300, ok(503))
      .replay(20 * S, "user_sam");
    const timeline = timelineOf(requestWith(), [billing], {
      pausedSince: 10 * S,
    });
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 503",
      `waited for retry 340..${10 * S}`,
      `waited for paused ${10 * S}..${20 * S}`,
      `replayed at ${20 * S} by user_sam`,
      `waited for paused ${20 * S}..now`,
    ]);
  });

  test("a replay before a pause began ends the retry's wait at the replay", () => {
    const billing = history("billing")
      .attempt(40, 300, ok(503))
      .replay(5 * S, "user_sam");
    const timeline = timelineOf(requestWith(), [billing], {
      pausedSince: 10 * S,
    });
    expect(said(timeline.lanes[0])).toEqual([
      "attempt 1 at 40: 503",
      `waited for retry 340..${5 * S}`,
      `replayed at ${5 * S} by user_sam`,
      `waited for paused ${10 * S}..now`,
    ]);
  });

  test("a pause leaves a settled delivery as it was", () => {
    const timeline = timelineOf(
      requestWith(),
      [history("api").attempt(40, 80, ok())],
      { pausedSince: 10 * S },
    );
    expect(said(timeline.lanes[0])).toEqual(["attempt 1 at 40: 200"]);
  });

  test("a machine's delivery paused while it waits", () => {
    const laptop = history("laptop", { via: "listen" });
    const timeline = timelineOf(requestWith(), [laptop], {
      pausedSince: 5 * M,
    });
    expect(said(timeline.lanes[0])).toEqual([
      `waited for machine 0..${5 * M}`,
      `waited for paused ${5 * M}..now`,
    ]);
  });

  test("an attempt's place is the log's order, not its sender's clock", () => {
    // A machine whose clock is behind reports an attempt that starts
    // before the replay it answers.
    const laptop = history("laptop", { via: "listen" })
      .attempt(100, 20, ok(500))
      .replay(H, "user_sam")
      .attempt(H - 5 * S, 20, ok());
    const timeline = timelineOf(requestWith(), [laptop]);
    expect(said(timeline.lanes[0])).toEqual([
      "waited for machine 0..100",
      "attempt 1 at 100: 500",
      "ended at 120: attempts 1",
      `replayed at ${H} by user_sam`,
      `attempt 2 at ${H - 5 * S}: 200`,
    ]);
  });
});

describe("the stories", () => {
  test("held, then checked again and released: drawn as it happened", () => {
    const request = requestWith(noMatch);
    const checkedAt = 41 * M + 12 * S;
    const check = RequestCheckedAgain.of(
      request,
      verified,
      "verified",
      2,
      at(checkedAt),
      "user_sam",
    );
    const api = history("api", { createdAt: checkedAt }).attempt(
      checkedAt + 30,
      91,
      ok(),
    );
    const billing = history("billing", { createdAt: checkedAt }).attempt(
      checkedAt + 33,
      120,
      ok(),
    );
    const timeline = timelineOf(request, [api, billing], { before: [check] });

    expect(stage(timeline, "Verify")).toEqual({
      _tag: "Verify",
      state: "done",
      checks: [
        {
          at: at(0),
          kind: "arrival",
          verification: noMatch,
          outcome: null,
          by: null,
        },
        {
          at: at(checkedAt),
          kind: "again",
          verification: verified,
          outcome: "verified",
          by: "user_sam",
        },
      ],
      why: null,
    });
    expect(stage(timeline, "Route")).toMatchObject({
      state: "done",
      at: at(checkedAt),
      destinations: [
        { destination: "api", by: "check" },
        { destination: "billing", by: "check" },
      ],
    });
    expect(stage(timeline, "Deliver")).toMatchObject({
      state: "done",
      delivered: 2,
    });
    expect(timeline.lanes.map((lane) => lane.createdAt)).toEqual([
      at(checkedAt),
      at(checkedAt),
    ]);
  });

  test("checked again and still held: Verify failed twice, Route waits", () => {
    const request = requestWith(noMatch);
    const check = RequestCheckedAgain.of(request, noMatch, "held", 0, at(H));
    const timeline = timelineOf(request, [], { before: [check] });
    expect(stage(timeline, "Verify")).toMatchObject({
      state: "failed",
      checks: [
        { kind: "arrival" },
        { kind: "again", outcome: "held", by: null },
      ],
    });
    expect(stage(timeline, "Route").state).toBe("waiting");
  });

  test("released because its source no longer verifies", () => {
    const request = requestWith(noMatch);
    const check = RequestCheckedAgain.of(request, null, "released", 1, at(H));
    const api = history("api", { createdAt: H }).attempt(H + 20, 50, ok());
    const timeline = timelineOf(request, [api], { before: [check] });
    expect(stage(timeline, "Verify")).toMatchObject({
      state: "done",
      checks: [
        { kind: "arrival", verification: noMatch },
        { kind: "again", verification: null, outcome: "released" },
      ],
    });
  });

  test("failed over a day, then replayed once it was fixed", () => {
    const ci = history("ci").attempt(38, 66, ok(202));
    const deploys = history("deploys");
    const gaps = [30 * S, 5 * M, 30 * M, 2 * H, 8 * H];
    let start = 40;
    for (let i = 0; i < 6; i++) {
      deploys.attempt(start, 30 * S, timedOut);
      start += 30 * S + (gaps[i] ?? 0);
    }
    const replayAt = 2 * D + 3 * H + 14 * M;
    deploys.replay(replayAt, "user_sam").attempt(replayAt + 25, 140, ok());
    const timeline = timelineOf(requestWith(verified), [ci, deploys]);

    const steps = said(timeline.lanes[1]);
    expect(steps.slice(-3)).toEqual([
      `ended at ${start - (gaps[5] ?? 0)}: attempts 6`,
      `replayed at ${replayAt} by user_sam`,
      `attempt 7 at ${replayAt + 25}: 200`,
    ]);
    expect(timeline.lanes[1]).toMatchObject({
      status: "delivered",
      attempts: 7,
    });
    expect(stage(timeline, "Deliver")).toMatchObject({
      state: "done",
      delivered: 2,
    });
  });

  test("a long lane keeps its first and last attempts, and folds the rest", () => {
    // Replayed again and again: each replay a mark, each attempt a 500.
    const busy = history("busy", { waits: [] });
    let time = 0;
    const total = maxFirstAttempts + maxLastAttempts + 12;
    for (let i = 0; i < total; i++) {
      if (i > 0) {
        time += M;
        busy.replay(time);
      }
      busy.attempt(time + 10, 50, ok(500));
    }
    const timeline = timelineOf(requestWith(), [busy]);
    const lane = timeline.lanes[0];
    const attempts = (lane?.steps ?? []).filter(
      (step) => step._tag === "Attempt",
    );
    expect(lane?.attempts).toBe(total);
    expect(attempts).toHaveLength(maxFirstAttempts + maxLastAttempts);
    expect(attempts.map((step) => step.number)).toEqual([
      ...Array.from({ length: maxFirstAttempts }, (_, i) => i + 1),
      ...Array.from({ length: maxLastAttempts }, (_, i) => total - 39 + i),
    ]);
    const fold = (lane?.steps ?? []).find((step) => step._tag === "Folded");
    expect(fold).toEqual({
      _tag: "Folded",
      attempts: 12,
      // From the end of the tenth to the start of the first of the last.
      from: at(9 * M + 10 + 50),
      to: at((total - 40) * M + 10),
    });
  });

  test("a fold is never drawn backwards when senders' clocks disagree", () => {
    const busy = history("busy", { waits: [] });
    let time = 0;
    const total = maxFirstAttempts + maxLastAttempts + 3;
    for (let i = 0; i < total; i++) {
      if (i > 0) {
        time += M;
        busy.replay(time);
      }
      // The first of the last attempts kept, from a clock far behind.
      const start = i === total - maxLastAttempts ? 5 : time + 10;
      busy.attempt(start, 50, ok(500));
    }
    const timeline = timelineOf(requestWith(), [busy]);
    const fold = timeline.lanes[0]?.steps.find(
      (step) => step._tag === "Folded",
    );
    expect(fold).toEqual({
      _tag: "Folded",
      attempts: 3,
      from: at(9 * M + 10 + 50),
      to: at(9 * M + 10 + 50),
    });
  });

  test("a lane of exactly the most it keeps folds nothing", () => {
    const busy = history("busy", { waits: [] });
    let time = 0;
    for (let i = 0; i < maxFirstAttempts + maxLastAttempts; i++) {
      if (i > 0) {
        time += M;
        busy.replay(time);
      }
      busy.attempt(time + 10, 50, ok(500));
    }
    const timeline = timelineOf(requestWith(), [busy]);
    expect(
      timeline.lanes[0]?.steps.some((step) => step._tag === "Folded"),
    ).toBe(false);
  });
});
