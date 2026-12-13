/**
 * Request timelines the dashboard's tests share, as the API answers them:
 * each state the mockup draws (`docs/mockups/timeline.html`). Retrying
 * with a countdown, held then released, not routed, failed then replayed
 * (a lane long enough to be drawn with a run folded into one bar), and a
 * machine's delivery; and attempts read whole.
 */
import { Timeline, TimelineRequest } from "@durablehooks/api/Timeline";
import {
  RequestDetail,
  type RequestVerification,
} from "@durablehooks/api/Verdicts";
import { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import {
  Attempt,
  Responded,
  TimedOut,
} from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import type { Lane, Step } from "@durablehooks/delivery/domain/RequestTimeline";
import type { SentHeaders } from "@durablehooks/delivery/domain/SentHeaders";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { DateTime } from "effect";
import { deliveryId, environmentId, requestId } from "./fixtures.ts";
import { failures, passed, verdict } from "./verdicts.ts";

/** When every timeline here arrived: six minutes before `now`. */
export const T0 = DateTime.makeUnsafe("2026-11-27T11:54:00Z");
const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

/** A moment `millis` after the arrival. */
export const at = (millis: number) =>
  DateTime.makeUnsafe(DateTime.toEpochMillis(T0) + millis);

/** Attempt `number` of lane `lane`. */
export const attemptId = (lane: number, number: number) =>
  AttemptId.make(
    `att_01M8E3EC4TV8ZV9Y0EM9DK${lane}${String(number).padStart(3, "0")}`,
  );

/** A member who replays and checks again: Sam. */
export const sam = UserId.make("user_sam");
export const members = [
  new Member({
    userId: sam,
    name: "Sam Rivera",
    email: "sam@acme.test",
    role: "admin",
    joinedAt: T0,
  }),
];

const request = (
  overrides: Partial<ConstructorParameters<typeof TimelineRequest>[0]> = {},
) =>
  new TimelineRequest({
    id: requestId(1),
    environmentId,
    receivedAt: T0,
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    contentType: "application/json",
    bodySize: 2150,
    verification: verdict(passed()),
    test: false,
    ...overrides,
  });

const attempt = (
  lane: number,
  number: number,
  start: number,
  durationMillis: number,
  answer: number | "TimedOut" | "Unreachable",
): Step => ({
  _tag: "Attempt",
  attemptId: attemptId(lane, number),
  number,
  startedAt: at(start),
  durationMillis,
  outcome: typeof answer === "number" ? "Responded" : answer,
  status: typeof answer === "number" ? answer : null,
  url: lane === 3 ? "http://localhost:3000/api/stripe" : (urls[lane] ?? null),
});

const retry = (from: number, to: number): Step => ({
  _tag: "Waited",
  reason: "retry",
  from: at(from),
  to: at(to),
});

const urls: Record<number, string> = {
  1: "https://api.acme.io/webhooks/stripe",
  2: "https://billing.acme.io/hooks",
  3: "http://localhost:3000/api/stripe",
  4: "https://ci.acme.io/github",
  5: "https://deploys.acme.io/hook",
};

const lane = (
  index: number,
  destination: string,
  status: Lane["status"],
  steps: ReadonlyArray<Step>,
  options: { readonly via?: Lane["via"]; readonly createdAt?: number } = {},
): Lane => ({
  deliveryId: deliveryId(index),
  destination,
  url: urls[index] ?? "https://example.test",
  via: options.via ?? "dispatch",
  status,
  createdAt: at(options.createdAt ?? 0),
  attempts: steps.filter((step) => step._tag === "Attempt").length,
  steps,
});

const arrivalCheck = (verification: RequestVerification) => ({
  at: T0,
  kind: "arrival" as const,
  verification,
  outcome: null,
  by: null,
});

const routed = (
  lanes: ReadonlyArray<Lane>,
  when = 0,
  by: "arrival" | "check" = "arrival",
) => ({
  _tag: "Route" as const,
  state: "done" as const,
  at: at(when),
  destinations: lanes.map((each) => ({
    deliveryId: each.deliveryId,
    destination: each.destination,
    at: at(when),
    by,
  })),
  why: null,
});

/**
 * A Stripe webhook, verified, routed to three destinations: one delivered,
 * one retrying, its next attempt a minute and twelve seconds after `now`,
 * and one a machine sent after waiting for it.
 */
export const retrying = (): Timeline => {
  const lanes = [
    lane(1, "api-prod", "delivered", [attempt(1, 1, 41, 84, 200)]),
    lane(2, "billing", "pending", [
      attempt(2, 1, 44, 312, 503),
      retry(356, 30_356),
      attempt(2, 2, 30_356, 640, 500),
      retry(30_996, 6 * M + 72 * S),
      { _tag: "Next", at: at(6 * M + 72 * S) },
    ]),
    lane(
      3,
      "kai-laptop",
      "delivered",
      [
        {
          _tag: "Waited",
          reason: "machine",
          from: T0,
          to: at(4 * M + 12 * S),
        },
        attempt(3, 1, 4 * M + 12 * S, 38, 200),
      ],
      { via: "listen" },
    ),
  ];
  return new Timeline({
    request: request(),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      {
        _tag: "Verify",
        state: "done",
        checks: [arrivalCheck(verdict(passed()))],
        why: null,
      },
      routed(lanes),
      {
        _tag: "Deliver",
        state: "waiting",
        delivered: 2,
        failed: 0,
        pending: 1,
        why: null,
      },
    ],
    lanes,
  });
};

/** Held 41 minutes and 12 seconds, then checked again by Sam: released. */
export const released = 41 * M + 12 * S;

/**
 * The signature did not match, so it was held. Then the right secret was
 * set and Sam checked it again: verified, routed and delivered from then.
 */
export const heldThenReleased = (): Timeline => {
  const lanes = [
    lane(1, "api-prod", "delivered", [attempt(1, 1, released + 30, 91, 200)], {
      createdAt: released,
    }),
    lane(2, "billing", "delivered", [attempt(2, 1, released + 33, 120, 200)], {
      createdAt: released,
    }),
  ];
  return new Timeline({
    request: request(),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      {
        _tag: "Verify",
        state: "done",
        checks: [
          arrivalCheck(verdict(failures.NoMatch)),
          {
            at: at(released),
            kind: "again",
            verification: verdict(passed()),
            outcome: "verified",
            by: sam,
          },
        ],
        why: null,
      },
      routed(lanes, released, "check"),
      {
        _tag: "Deliver",
        state: "done",
        delivered: 2,
        failed: 0,
        pending: 0,
        why: null,
      },
    ],
    lanes,
  });
};

/** A Shopify webhook: not verified, and no connection sends it anywhere. */
export const unrouted = (): Timeline =>
  new Timeline({
    request: request({
      path: "/shopify",
      source: "shopify",
      bodySize: 3890,
      verification: null,
    }),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      { _tag: "Verify", state: "idle", checks: [], why: "notVerified" },
      {
        _tag: "Route",
        state: "idle",
        at: null,
        destinations: [],
        why: "noConnection",
      },
      {
        _tag: "Deliver",
        state: "idle",
        delivered: 0,
        failed: 0,
        pending: 0,
        why: "unrouted",
      },
    ],
    lanes: [],
  });

/** When the failed delivery was replayed, with an API key. */
export const replayedAt = 2 * D + 3 * H + 14 * M;

/**
 * A destination that timed out on every attempt over a day, so its
 * delivery failed; replayed two days later, with an API key, once it was
 * fixed. Six 30-second timeouts make too many breaks for the room, so the
 * first five are drawn as one bar.
 */
export const failedThenReplayed = (): Timeline => {
  const waits = [30 * S, 5 * M, 30 * M, 2 * H, 8 * H];
  const steps: Array<Step> = [];
  let time = 40;
  for (let index = 0; index < 6; index++) {
    steps.push(attempt(5, index + 1, time, 30 * S, "TimedOut"));
    time += 30 * S;
    const wait = waits[index];
    if (wait !== undefined) {
      steps.push(retry(time, time + wait));
      time += wait;
    }
  }
  steps.push({ _tag: "Ended", at: at(time), reason: "attempts", attempts: 6 });
  steps.push({
    _tag: "Replayed",
    at: at(replayedAt),
    by: "key_01M8E3EC4TV8ZV9Y0EM9DK4200",
  });
  steps.push(attempt(5, 7, replayedAt + 25, 140, 200));
  const lanes = [
    lane(4, "ci", "delivered", [attempt(4, 1, 38, 66, 202)]),
    lane(5, "deploys", "delivered", steps),
  ];
  return new Timeline({
    request: request({
      path: "/github",
      source: "github",
      bodySize: 6350,
      verification: verdict(passed(), "enforce", "github"),
    }),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      {
        _tag: "Verify",
        state: "done",
        checks: [arrivalCheck(verdict(passed(), "enforce", "github"))],
        why: null,
      },
      routed(lanes),
      {
        _tag: "Deliver",
        state: "done",
        delivered: 2,
        failed: 0,
        pending: 0,
        why: null,
      },
    ],
    lanes,
  });
};

/**
 * A Stripe webhook whose billing delivery answered 500 three times and
 * failed, beside one to api-prod that was delivered: the case where a
 * person's handler needs fixing.
 */
export const failedToBilling = (): Timeline => {
  const lanes = [
    lane(1, "api-prod", "delivered", [attempt(1, 1, 41, 84, 200)]),
    lane(2, "billing", "failed", [
      attempt(2, 1, 44, 312, 500),
      retry(356, 30_356),
      attempt(2, 2, 30_356, 280, 500),
      retry(30_636, 5 * M),
      attempt(2, 3, 5 * M, 301, 500),
      { _tag: "Ended", at: at(5 * M + 301), reason: "attempts", attempts: 3 },
    ]),
  ];
  return new Timeline({
    request: request(),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      {
        _tag: "Verify",
        state: "done",
        checks: [arrivalCheck(verdict(passed()))],
        why: null,
      },
      routed(lanes),
      {
        _tag: "Deliver",
        state: "failed",
        delivered: 1,
        failed: 1,
        pending: 0,
        why: null,
      },
    ],
    lanes,
  });
};

/** When Sam replayed billing's failed delivery, once the handler was fixed. */
export const billingReplayedAt = 20 * M;

/**
 * `failedToBilling` after its person came back: billing's handler fixed,
 * Sam replayed the failed delivery and it answered 200. What failed is
 * still on the lane, before the replay that delivered it.
 */
export const billingReplayed = (): Timeline => {
  const lanes = [
    lane(1, "api-prod", "delivered", [attempt(1, 1, 41, 84, 200)]),
    lane(2, "billing", "delivered", [
      attempt(2, 1, 44, 312, 500),
      retry(356, 30_356),
      attempt(2, 2, 30_356, 280, 500),
      retry(30_636, 5 * M),
      attempt(2, 3, 5 * M, 301, 500),
      { _tag: "Ended", at: at(5 * M + 301), reason: "attempts", attempts: 3 },
      { _tag: "Replayed", at: at(billingReplayedAt), by: sam },
      attempt(2, 4, billingReplayedAt + 20, 96, 200),
    ]),
  ];
  return new Timeline({
    request: request(),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      {
        _tag: "Verify",
        state: "done",
        checks: [arrivalCheck(verdict(passed()))],
        why: null,
      },
      routed(lanes),
      {
        _tag: "Deliver",
        state: "done",
        delivered: 2,
        failed: 0,
        pending: 0,
        why: null,
      },
    ],
    lanes,
  });
};

/**
 * `billingReplayed` replayed again ten minutes later, and delivered again:
 * what the timeline reads once a second replay is stored.
 */
export const billingReplayedTwice = (): Timeline => {
  const once = billingReplayed();
  const again = billingReplayedAt + 10 * M;
  return new Timeline({
    request: once.request,
    stages: once.stages,
    lanes: once.lanes.map((each) =>
      each.destination === "billing"
        ? {
            ...each,
            attempts: 5,
            steps: [
              ...each.steps,
              { _tag: "Replayed", at: at(again), by: sam },
              attempt(2, 5, again + 20, 90, 200),
            ],
          }
        : each,
    ),
  });
};

/**
 * `timeline` with a third destination, ci, that answered 500 twice and
 * failed: a request with a failure beside billing's, after it.
 */
const withCiFailed = (timeline: Timeline): Timeline => {
  const lanes = [
    ...timeline.lanes,
    lane(4, "ci", "failed", [
      attempt(4, 1, 46, 120, 500),
      retry(166, 30_166),
      attempt(4, 2, 30_166, 110, 500),
      { _tag: "Ended", at: at(30_276), reason: "attempts", attempts: 2 },
    ]),
  ];
  const failed = lanes.filter((each) => each.status === "failed").length;
  return new Timeline({
    request: timeline.request,
    stages: [
      ...timeline.stages.filter(
        (stage) => stage._tag !== "Route" && stage._tag !== "Deliver",
      ),
      routed(lanes),
      {
        _tag: "Deliver",
        state: "failed",
        delivered: lanes.length - failed,
        failed,
        pending: 0,
        why: null,
      },
    ],
    lanes,
  });
};

/** Billing's and ci's deliveries both failed: billing's is the first. */
export const failedToBillingAndCi = (): Timeline =>
  withCiFailed(failedToBilling());

/**
 * `failedToBillingAndCi` once billing was replayed and answered 200: ci's
 * failure is now the first thing wrong.
 */
export const billingReplayedCiFailed = (): Timeline =>
  withCiFailed(billingReplayed());

/**
 * `failedToBillingAndCi` just after billing was replayed: pending again,
 * the replay's attempt due and not yet made, as a read between the replay
 * and its attempt shows it.
 */
export const billingReplayDue = (): Timeline => {
  const failed = failedToBillingAndCi();
  return new Timeline({
    request: failed.request,
    stages: failed.stages,
    lanes: failed.lanes.map((each) =>
      each.destination === "billing"
        ? {
            ...each,
            status: "pending" as const,
            steps: [
              ...each.steps,
              { _tag: "Replayed", at: at(billingReplayedAt), by: sam },
              { _tag: "Next", at: at(billingReplayedAt) },
            ],
          }
        : each,
    ),
  });
};

/** When billing's retry was replayed or attempted in the cases below: `now`. */
export const retryReplayedAt = 6 * M;

/**
 * `retrying` with billing's third attempt answered `answer` at
 * `retryReplayedAt`, after `before`: delivered on a 2xx, else pending again
 * with its next retry a minute later. Without an answer, its attempt is
 * still due then.
 */
const billingRetried = (
  before: ReadonlyArray<Step>,
  answer: number | undefined,
): Timeline => {
  const timeline = retrying();
  const start = retryReplayedAt + 20;
  const end = start + 85;
  const delivered = answer !== undefined && answer >= 200 && answer < 300;
  return new Timeline({
    request: timeline.request,
    stages: timeline.stages.map((stage) =>
      stage._tag === "Deliver" && delivered
        ? { ...stage, state: "done" as const, delivered: 3, pending: 0 }
        : stage,
    ),
    lanes: timeline.lanes.map((each) =>
      each.destination === "billing"
        ? {
            ...each,
            status: delivered ? ("delivered" as const) : ("pending" as const),
            attempts: answer === undefined ? 2 : 3,
            steps: [
              ...each.steps.slice(0, 3),
              ...before,
              ...(answer === undefined
                ? [{ _tag: "Next" as const, at: at(retryReplayedAt) }]
                : [
                    attempt(2, 3, start, 85, answer),
                    ...(delivered
                      ? []
                      : [
                          retry(end, end + M),
                          { _tag: "Next" as const, at: at(end + M) },
                        ]),
                  ]),
            ],
          }
        : each,
    ),
  });
};

/**
 * `retrying` once Sam replayed billing's retry before it was due:
 * reopened, so the lane has the replay, then its attempt still due, or,
 * with `answer`, that attempt as it answered.
 */
export const retryingReplayed = (answer?: number): Timeline =>
  billingRetried(
    [
      retry(30_996, retryReplayedAt),
      { _tag: "Replayed", at: at(retryReplayedAt), by: sam },
    ],
    answer,
  );

/**
 * `retrying` with billing's retry due a minute before `now` and not yet
 * made: a replay finds it owed, and stores nothing. With `answer`, the
 * attempt then made, with no replay on the lane.
 */
export const retryDue = (answer?: number): Timeline =>
  answer === undefined
    ? new Timeline({
        ...retrying(),
        lanes: retrying().lanes.map((each) =>
          each.destination === "billing"
            ? {
                ...each,
                steps: [
                  ...each.steps.slice(0, 3),
                  retry(30_996, 5 * M),
                  { _tag: "Next", at: at(5 * M) },
                ],
              }
            : each,
        ),
      })
    : billingRetried([retry(30_996, 5 * M)], answer);

/**
 * A request routed to billing, failed, and to a machine's destination
 * nobody took, cancelled: a delivery with no attempt beside another's
 * failure.
 */
export const failedBesideMachineCancelled = (): Timeline => {
  const failed = failedToBilling();
  const cancelledLane = machineCancelled().lanes[0];
  if (cancelledLane === undefined) throw new Error("no lane");
  const lanes = [...failed.lanes, cancelledLane];
  return new Timeline({
    request: failed.request,
    stages: [
      ...failed.stages.filter(
        (stage) => stage._tag !== "Route" && stage._tag !== "Deliver",
      ),
      routed(lanes),
      {
        _tag: "Deliver",
        state: "failed",
        delivered: 1,
        failed: 1,
        pending: 0,
        cancelled: 1,
        why: null,
      },
    ],
    lanes,
  });
};

/**
 * Deliveries a machine sends: one it took after four minutes, and one
 * still waiting for a machine to take it.
 */
export const machine = (): Timeline => {
  const lanes = [
    lane(
      3,
      "kai-laptop",
      "delivered",
      [
        {
          _tag: "Waited",
          reason: "machine",
          from: T0,
          to: at(4 * M + 12 * S),
        },
        attempt(3, 1, 4 * M + 12 * S, 38, 200),
      ],
      { via: "listen" },
    ),
    lane(
      6,
      "kai-desktop",
      "pending",
      [{ _tag: "Waited", reason: "machine", from: T0, to: null }],
      { via: "listen" },
    ),
  ];
  return new Timeline({
    request: request({ verification: null }),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      { _tag: "Verify", state: "idle", checks: [], why: "notVerified" },
      routed(lanes),
      {
        _tag: "Deliver",
        state: "waiting",
        delivered: 1,
        failed: 0,
        pending: 1,
        why: null,
      },
    ],
    lanes,
  });
};

/**
 * As `retrying`, but billing was cancelled by hand two minutes in, after
 * two attempts, by Sam: its wait for the third ends at the cancel.
 */
export const cancelled = (): Timeline => {
  const lanes = [
    lane(1, "api-prod", "delivered", [attempt(1, 1, 41, 84, 200)]),
    lane(2, "billing", "cancelled", [
      attempt(2, 1, 44, 312, 503),
      retry(356, 30_356),
      attempt(2, 2, 30_356, 640, 500),
      retry(30_996, 2 * M),
      { _tag: "Cancelled", at: at(2 * M), by: sam },
    ]),
  ];
  return new Timeline({
    request: request(),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      {
        _tag: "Verify",
        state: "done",
        checks: [arrivalCheck(verdict(passed()))],
        why: null,
      },
      routed(lanes),
      {
        _tag: "Deliver",
        state: "done",
        delivered: 1,
        failed: 0,
        pending: 0,
        cancelled: 1,
        why: null,
      },
    ],
    lanes,
  });
};

/**
 * A machine's delivery nobody took, cancelled after three minutes: never
 * attempted, so its lane offers its own Replay.
 */
export const machineCancelled = (): Timeline => cancelledBeforeAttempt(false);
export const subscriberCancelled = (): Timeline => cancelledBeforeAttempt(true);

const cancelledBeforeAttempt = (outgoing: boolean): Timeline => {
  const lanes = [
    lane(
      6,
      outgoing ? "acme.billing" : "kai-desktop",
      "cancelled",
      outgoing
        ? [{ _tag: "Cancelled", at: at(3 * M), by: null }]
        : [
            { _tag: "Waited", reason: "machine", from: T0, to: at(3 * M) },
            { _tag: "Cancelled", at: at(3 * M), by: null },
          ],
      { via: outgoing ? "dispatch" : "listen" },
    ),
  ];
  return new Timeline({
    request: request({
      verification: null,
      ...(outgoing
        ? { source: "@acme", path: "/@acme", eventType: "invoice.paid" }
        : {}),
    }),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      { _tag: "Verify", state: "idle", checks: [], why: "notVerified" },
      routed(lanes),
      {
        _tag: "Deliver",
        state: "idle",
        delivered: 0,
        failed: 0,
        pending: 0,
        cancelled: 1,
        why: null,
      },
    ],
    lanes,
  });
};

const bytes = (text: string) => new TextEncoder().encode(text);

/** What a verified request's attempt sent: ours, and Stripe's made fresh. */
export const sentVerified: SentHeaders = {
  added: [
    { _tag: "Shown", name: "x-durablehooks-request-id", value: requestId(1) },
    { _tag: "Shown", name: "webhook-id", value: deliveryId(2) },
    {
      _tag: "Signature",
      name: "webhook-signature",
      signers: [
        {
          _tag: "Ours",
          secrets: [
            { lastFour: "a3f9", standing: "current" },
            { lastFour: "c0de", standing: "previous" },
          ],
        },
      ],
    },
    {
      _tag: "Signature",
      name: "stripe-signature",
      signers: [
        {
          _tag: "Fresh",
          scheme: "stripe",
          secrets: [{ lastFour: "7b21", standing: "current" }],
        },
      ],
    },
    { _tag: "Shown", name: "x-durablehooks-verified", value: "true" },
  ],
  forwarded: ["content-type", "user-agent", "accept"],
};

/** Billing's second attempt whole: a 500, with the headers it answered with. */
export const billingAnswered = (
  sent: SentHeaders | null = sentVerified,
  headers = true,
) =>
  new AttemptDetail({
    attempt: new Attempt({
      id: attemptId(2, 2),
      deliveryId: deliveryId(2),
      number: 2,
      url: urls[2] ?? null,
      startedAt: at(30_356),
      durationMillis: 640,
      outcome: new Responded({
        status: 500,
        contentType: "application/json",
        bodyExcerpt: bytes('{"error":"upstream database unavailable"}'),
        ...(headers
          ? {
              headers: {
                headers: [
                  { name: "content-type", value: "application/json" },
                  { name: "retry-after", value: "120" },
                  { name: "set-cookie", value: null },
                ],
                cut: false,
              },
            }
          : {}),
      }),
    }),
    sent,
  });

/** Billing's replay whole: the 200 its fixed handler answered. */
export const billingReplayAnswered = () =>
  new AttemptDetail({
    attempt: new Attempt({
      id: attemptId(2, 4),
      deliveryId: deliveryId(2),
      number: 4,
      url: urls[2] ?? null,
      startedAt: at(billingReplayedAt + 20),
      durationMillis: 96,
      outcome: new Responded({
        status: 200,
        contentType: "application/json",
        bodyExcerpt: bytes('{"received":true}'),
      }),
    }),
    sent: sentVerified,
  });

/** Billing's third attempt whole, made at `retryReplayedAt`. */
export const billingRetryAnswered = (status: number) =>
  new AttemptDetail({
    attempt: new Attempt({
      id: attemptId(2, 3),
      deliveryId: deliveryId(2),
      number: 3,
      url: urls[2] ?? null,
      startedAt: at(retryReplayedAt + 20),
      durationMillis: 85,
      outcome: new Responded({
        status,
        contentType: "application/json",
        bodyExcerpt: bytes("{}"),
      }),
    }),
    sent: sentVerified,
  });

/** One of the deploys' timeouts whole. */
export const timedOut = (number: number) =>
  new AttemptDetail({
    attempt: new Attempt({
      id: attemptId(5, number),
      deliveryId: deliveryId(5),
      number,
      url: urls[5] ?? null,
      startedAt: at(40),
      durationMillis: 30 * S,
      outcome: new TimedOut({ afterMillis: 30 * S }),
    }),
    sent: null,
  });

/** The Shopify webhook routing sends nowhere, as the request's own read. */
export const shopifyRequest = () =>
  new RequestDetail({
    id: requestId(1),
    environmentId,
    receivedAt: T0,
    method: "POST",
    path: "/shopify",
    query: "",
    source: "shopify",
    headers: { "content-type": "application/json" },
    body: bytes('{"id":820982911946154500}'),
    verification: null,
    test: false,
  });

/**
 * The timeline of a Stripe request with no deliveries, checked once as it
 * arrived with `verification`: held where that holds it, else routed
 * nowhere. `null` is a request whose source does not verify.
 */
export const checkedTimeline = (
  verification: RequestVerification | null,
  test = false,
): Timeline => {
  const held = verification?.held === true;
  return new Timeline({
    request: request({ verification, test }),
    stages: [
      { _tag: "Received", state: "done", at: T0 },
      verification === null
        ? { _tag: "Verify", state: "idle", checks: [], why: "notVerified" }
        : {
            _tag: "Verify",
            state: verification.status === "failed" ? "failed" : "done",
            checks: [arrivalCheck(verification)],
            why: null,
          },
      {
        _tag: "Route",
        state: held ? "waiting" : "idle",
        at: null,
        destinations: [],
        why: held ? "held" : "noConnection",
      },
      {
        _tag: "Deliver",
        state: "idle",
        delivered: 0,
        failed: 0,
        pending: 0,
        why: held ? "held" : "unrouted",
      },
    ],
    lanes: [],
  });
};
