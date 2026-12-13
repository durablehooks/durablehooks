/**
 * Every sentence a request's timeline says (`domain/Timeline.ts`), as
 * plain functions: lengths of time, each stage's word and line, a lane's state, its
 * waits and marks, an attempt read out, who replayed, a signature
 * described and never its value, and what is chosen by default.
 */
import { describe, expect, test } from "bun:test";
import { Timeline } from "@durablehooks/api/Timeline";
import { DateTime } from "effect";
import * as Words from "../../src/app/domain/Timeline.ts";
import { deliveryId, now } from "./fixtures.ts";
import {
  at,
  attemptId,
  billingReplayed,
  billingReplayedAt,
  billingReplayedCiFailed,
  cancelled,
  failedBesideMachineCancelled,
  failedThenReplayed,
  failedToBilling,
  heldThenReleased,
  machine,
  machineCancelled,
  retrying,
  sam,
  sentVerified,
  T0,
  unrouted,
} from "./timelines.ts";

const names: Words.Names = new Map([[sam, "Sam Rivera"]]);

describe("lengths of time", () => {
  test.each([
    [84, "84 ms"],
    [1240, "1.2 s"],
    [30_000, "30 s"],
    [72_000, "1 m 12 s"],
    [5 * 60_000, "5 m"],
    [2 * 3_600_000 + 4 * 60_000, "2 h 4 m"],
    [2 * 86_400_000 + 3 * 3_600_000 + 14 * 60_000, "2 d 3 h"],
  ])("%i ms is written %s", (millis, said) => {
    expect(Words.length(millis)).toBe(said);
  });

  test.each([
    [84, "84 milliseconds"],
    [1200, "1.2 seconds"],
    [1000, "1.0 second"],
    [30_000, "30 seconds"],
    [72_000, "1 minute 12 seconds"],
    [3_660_000, "1 hour 1 minute"],
  ])("%i ms is read out %s", (millis, said) => {
    expect(Words.spoken(millis)).toBe(said);
  });

  test("a clock on the axis names the day where it changes", () => {
    expect(Words.axisClock(T0, undefined)).toBe("27 Nov 11:54:00");
    expect(Words.axisClock(T0, T0)).toBe("11:54:00");
    expect(
      Words.clockMillis(DateTime.makeUnsafe("2026-11-27T11:54:00.041Z")),
    ).toBe("11:54:00.041");
  });
});

describe("the stages", () => {
  test("retrying: verified, routed, and how its deliveries stand together", () => {
    const timeline = retrying();
    expect(Words.verifyWord(Words.verifyOf(timeline))).toBe("Verified");
    expect(Words.routeWord(Words.routeOf(timeline))).toBe("Routed");
    // Its detail says where it went.
    expect(Words.routeLine(Words.routeOf(timeline), "stripe")).toBe(
      "Sent to 3 destinations",
    );
    expect(Words.deliverWord(Words.deliverOf(timeline))).toBe("Pending");
  });

  test("held, then released by a check made again", () => {
    const timeline = heldThenReleased();
    const verify = Words.verifyOf(timeline);
    expect(Words.verifyWord(verify)).toBe("Verified");
    const [arrival, again] = verify.checks;
    if (arrival === undefined || again === undefined) throw new Error();
    // Each check, as a screen reader hears its mark.
    expect(Words.checkLine(arrival, names)).toBe("Signature did not match");
    expect(Words.checkLine(again, names)).toBe(
      "Checked again by Sam Rivera · verified, released",
    );
    expect(Words.deliverWord(Words.deliverOf(timeline))).toBe("Delivered");
  });

  test("not routed: each stage that did nothing says so in a word", () => {
    const timeline = unrouted();
    expect(Words.verifyWord(Words.verifyOf(timeline))).toBe("Not verified");
    expect(Words.notVerified("shopify")).toEqual({
      text: "Not verified: {} does not verify its webhooks",
      code: "shopify",
    });
    expect(Words.routeWord(Words.routeOf(timeline))).toBe("Not routed");
    expect(Words.routeLine(Words.routeOf(timeline), "shopify")).toBe(
      "No connection for shopify",
    );
    expect(Words.deliverWord(Words.deliverOf(timeline))).toBe("Skipped");
  });

  test("a held request is held at Verify, and skips Route", () => {
    const held = {
      _tag: "Route",
      state: "waiting",
      at: null,
      destinations: [],
      why: "held",
    } as const;
    expect(Words.routeWord(held)).toBe("Skipped");
    expect(Words.routeLine(held, "stripe")).toBe("Skipped");
    // Held on its first check, before any check made again.
    const verify = Words.verifyOf(heldThenReleased());
    const [arrival] = verify.checks;
    if (arrival === undefined) throw new Error();
    expect(Words.verifyWord({ ...verify, checks: [arrival] })).toBe("Held");
  });
});

describe("a cancelled delivery", () => {
  test("its lane says Cancelled, how far it got, and who cancelled it", () => {
    const [, billing] = cancelled().lanes;
    const [desktop] = machineCancelled().lanes;
    if (billing === undefined || desktop === undefined) throw new Error();
    expect(Words.laneWord(billing)).toBe("Cancelled");
    expect(Words.laneState(billing)).toBe("idle");
    expect(Words.laneLine(billing)).toBe("Cancelled after 2 attempts");
    expect(Words.laneLine(desktop)).toBe("Cancelled");
    expect(Words.cancelledLine(sam, names)).toBe("Cancelled by Sam Rivera");
    expect(Words.cancelledLine(null, names)).toBe("Cancelled");
    expect(Words.cancelledLine("key_1", names)).toBe(
      "Cancelled with an API key",
    );
    expect(Words.labels(cancelled())).toContain(sam);
  });

  test("Deliver says Cancelled only when every delivery was", () => {
    expect(Words.deliverWord(Words.deliverOf(machineCancelled()))).toBe(
      "Cancelled",
    );
    expect(Words.deliverWord(Words.deliverOf(cancelled()))).toBe("Delivered");
  });
});

describe("a lane", () => {
  test("says how it stands in a word, in words with its name, and where it goes", () => {
    const [api, billing, laptop] = retrying().lanes;
    if (api === undefined || billing === undefined || laptop === undefined)
      throw new Error();
    expect(Words.laneWord(api)).toBe("Delivered");
    expect(Words.laneWord(billing)).toBe("Retrying");
    expect(Words.laneWord(laptop)).toBe("Delivered");
    expect(Words.laneLine(api)).toBe("Delivered");
    expect(Words.laneLine(billing)).toBe("Retrying · attempt 3 next");
    expect(Words.laneLine(laptop)).toBe("Delivered by your machine");
    expect(Words.laneAddress(laptop)).toBe(
      "dh listen · localhost:3000/api/stripe",
    );
    const [, deploys] = failedThenReplayed().lanes;
    if (deploys === undefined) throw new Error();
    expect(Words.laneWord(deploys)).toBe("Delivered");
    expect(Words.laneLine(deploys)).toBe("Delivered after a replay");
    const [, waiting] = machine().lanes;
    if (waiting === undefined) throw new Error();
    expect(Words.laneWord(waiting)).toBe("Waiting");
    expect(Words.laneLine(waiting)).toBe("Waiting for your machine");
  });

  test("its waits, marks and endings, in a few words", () => {
    expect(
      Words.waitLine(
        {
          _tag: "Waited",
          reason: "retry",
          from: T0,
          to: DateTime.add(T0, { seconds: 30 }),
        },
        now,
      ),
    ).toBe("retry after 30 s");
    expect(
      Words.waitLine(
        {
          _tag: "Waited",
          reason: "retry",
          from: T0,
          to: DateTime.add(T0, { minutes: 10 }),
          retryAfter: true,
        },
        now,
      ),
    ).toBe("retry after 10 m · as Retry-After asked");
    expect(
      Words.waitLine(
        { _tag: "Waited", reason: "machine", from: T0, to: null },
        now,
      ),
    ).toBe("waiting for your machine · 6 m");
    expect(Words.replayedLine(sam, names)).toBe("Replayed by Sam Rivera");
    expect(Words.replayedLine("key_01M8E3EC4TV8ZV9Y0EM9DK4200", names)).toBe(
      "Replayed with an API key",
    );
    expect(Words.replayedLine("anyone", names)).toBe("Replayed");
    expect(
      Words.noResponse({
        _tag: "Unreachable",
        reason: "Not sent: http://10.0.0.5/hooks is not a public address.",
      }),
    ).toBe("Nothing was sent: http://10.0.0.5/hooks is not a public address.");
    expect(
      Words.noResponse({ _tag: "Unreachable", reason: "Connection refused" }),
    ).toBe("No response: it could not connect. Connection refused");
    expect(Words.replayedLine(null, names)).toBe("Replayed");
    expect(Words.replayedLine("user_gone", names)).toBe("Replayed by a member");
    expect(
      Words.endedLine({
        _tag: "Ended",
        at: T0,
        reason: "attempts",
        attempts: 6,
      }),
    ).toBe("Failed after 6 attempts");
    expect(
      Words.endedLine({
        _tag: "Ended",
        at: T0,
        reason: "noMachineListening",
        attempts: 0,
      }),
    ).toBe("Failed: no machine was listening");
    expect(
      Words.endedLine({
        _tag: "Ended",
        at: T0,
        reason: "machineDidNotTake",
        attempts: 0,
      }),
    ).toBe("Failed: no machine took it within an hour");
    expect(
      Words.endedText({
        _tag: "Ended",
        at: T0,
        reason: "noMachineListening",
        attempts: 0,
      }),
    ).toBe("No machine was listening: run dh listen, then replay it.");
    // Where it ended, why only where no attempt says it.
    expect(
      Words.endedWhy({
        _tag: "Ended",
        at: T0,
        reason: "attempts",
        attempts: 6,
      }),
    ).toBeNull();
    expect(
      Words.endedWhy({
        _tag: "Ended",
        at: T0,
        reason: "noMachineListening",
        attempts: 0,
      }),
    ).toBe("No machine was listening");
    expect(
      Words.nextLine(
        { _tag: "Next", at: DateTime.add(now, { seconds: 72 }) },
        now,
      ),
    ).toBe("next attempt in 1 m 12 s");
    expect(Words.nextLine({ _tag: "Next", at: T0 }, now)).toBe(
      "next attempt due now",
    );
    expect(
      Words.nextLine(
        {
          _tag: "Next",
          at: DateTime.add(now, { minutes: 10 }),
          retryAfter: true,
        },
        now,
      ),
    ).toBe("next attempt in 10 m · as Retry-After asked");
  });

  test("an attempt as a screen reader hears it", () => {
    const billing = retrying().lanes[1];
    if (billing === undefined) throw new Error();
    const found = Words.findAttempt(retrying(), attemptId(2, 2));
    expect(found?.lane.destination).toBe("billing");
    if (found === undefined) throw new Error();
    expect(Words.attemptSentence(found.attempt, found.waited)).toBe(
      "Attempt 2: 500, 640 milliseconds, after a wait of 30 seconds",
    );
    expect(Words.attemptLabel(found.attempt)).toBe("500 · 640 ms");
    const deploys = failedThenReplayed().lanes[1];
    if (deploys === undefined) throw new Error();
    const timeouts = Words.attemptsOf(deploys).slice(0, 5);
    expect(Words.runLabel(timeouts)).toBe("Timed out ×5");
    expect(Words.runSentence(timeouts)).toBe(
      "Attempts 1 to 5: timed out, each",
    );
  });
});

describe("what we sent", () => {
  test("a signature is described by who made it and its secret's last four", () => {
    const lines = sentVerified.added.flatMap((header) =>
      header._tag === "Signature" ? Words.signatureLines(header) : [],
    );
    expect(lines).toEqual([
      "Signed with your destination's secret ending {a3f9}",
      "Also signed with the previous secret ending {c0de} (rolling)",
      "Stripe signature made fresh with the source's secret ending {7b21}",
    ]);
    expect(Words.signerLines({ _tag: "Senders" })).toEqual([
      "The sender's own signature, sent as it came",
    ]);
  });
});

describe("what is chosen", () => {
  test("nothing in the address: the first thing that went wrong, else the last attempt", () => {
    expect(Words.defaultChoice(heldThenReleased())).toEqual({
      _tag: "Step",
      step: "verify",
    });
    expect(Words.defaultChoice(unrouted())).toEqual({
      _tag: "Step",
      step: "route",
    });
    expect(Words.defaultChoice(retrying())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(2, 2),
    });
    // Replayed and delivered: what it came to now, not what failed before.
    expect(Words.defaultChoice(failedThenReplayed())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(5, 7),
    });
    expect(Words.defaultChoice(billingReplayed())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(2, 4),
    });
    expect(Words.defaultChoice(machine())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(3, 1),
    });
  });

  test("a replay that failed again opens on that failure", () => {
    const replayed = billingReplayed();
    const [apiProd, billing] = replayed.lanes;
    const delivered = billing?.steps.at(-1);
    if (apiProd === undefined || billing === undefined) {
      throw new Error("billingReplayed has two lanes");
    }
    if (delivered?._tag !== "Attempt") {
      throw new Error("billing ends on its replay's attempt");
    }
    const failedAgain = {
      ...delivered,
      attemptId: attemptId(2, 6),
      number: 6,
      startedAt: at(billingReplayedAt + 60_000),
      status: 500,
    };
    const timeline = new Timeline({
      ...replayed,
      lanes: [
        apiProd,
        {
          ...billing,
          status: "failed",
          steps: [
            ...billing.steps,
            { _tag: "Replayed", at: at(billingReplayedAt + 59_000), by: null },
            failedAgain,
          ],
        },
      ],
    });
    expect(Words.defaultChoice(timeline)).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(2, 6),
    });
  });

  test("the address's choice, unless it names an attempt this request lacks", () => {
    // A link to what failed before a replay still opens on it.
    expect(
      Words.choiceOf(billingReplayed(), { attempt: attemptId(2, 3) }),
    ).toEqual({ _tag: "Attempt", attemptId: attemptId(2, 3) });
    expect(Words.choiceOf(retrying(), { step: "route" })).toEqual({
      _tag: "Step",
      step: "route",
    });
    expect(Words.choiceOf(retrying(), { attempt: attemptId(1, 1) })).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(1, 1),
    });
    expect(Words.choiceOf(retrying(), { attempt: attemptId(9, 9) })).toEqual(
      Words.defaultChoice(retrying()),
    );
  });

  test("opened from a delivery, its last attempt, not another destination's failure", () => {
    // api-prod was delivered, billing failed: a row of api-prod's opens on
    // api-prod's attempt, though nothing chosen would open on billing's.
    expect(Words.defaultChoice(failedToBilling())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(2, 3),
    });
    expect(
      Words.choiceOf(failedToBilling(), { delivery: deliveryId(1) }),
    ).toEqual({ _tag: "Attempt", attemptId: attemptId(1, 1) });
    expect(
      Words.choiceOf(failedToBilling(), { delivery: deliveryId(2) }),
    ).toEqual({ _tag: "Attempt", attemptId: attemptId(2, 3) });
    // What was chosen since still wins, and a delivery not on this
    // request falls back to the default.
    expect(
      Words.choiceOf(failedToBilling(), {
        delivery: deliveryId(1),
        step: "route",
      }),
    ).toEqual({ _tag: "Step", step: "route" });
    expect(
      Words.choiceOf(failedToBilling(), { delivery: deliveryId(9) }),
    ).toEqual(Words.defaultChoice(failedToBilling()));
  });

  test("a delivery not yet attempted opens on Route, where it is named, not on another's failure", () => {
    expect(
      Words.choiceOf(failedBesideMachineCancelled(), {
        delivery: deliveryId(6),
      }),
    ).toEqual({ _tag: "Step", step: "route" });
  });

  test("the delivery just replayed stays chosen once another's failure is first", () => {
    expect(Words.defaultChoice(billingReplayedCiFailed())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(4, 2),
    });
    expect(
      Words.choiceOf(billingReplayedCiFailed(), { delivery: deliveryId(2) }),
    ).toEqual({ _tag: "Attempt", attemptId: attemptId(2, 4) });
  });
});

describe("a delivery already delivered", () => {
  const lane = (timeline: Timeline, destination: string) => {
    const found = timeline.lanes.find(
      (each) => each.destination === destination,
    );
    if (found === undefined) throw new Error(`no lane ${destination}`);
    return found;
  };

  test("asks before a replay; a failed one, or one never delivered, does not", () => {
    // Delivered, or delivered after it failed: its handler succeeded.
    expect(Words.alreadyDelivered(lane(retrying(), "api-prod"))).toBe(true);
    expect(Words.alreadyDelivered(lane(billingReplayed(), "billing"))).toBe(
      true,
    );
    // A failure, retrying or cancelled with no 2xx, or never attempted.
    expect(Words.alreadyDelivered(lane(failedToBilling(), "billing"))).toBe(
      false,
    );
    expect(Words.alreadyDelivered(lane(retrying(), "billing"))).toBe(false);
    expect(Words.alreadyDelivered(lane(cancelled(), "billing"))).toBe(false);
    expect(
      Words.alreadyDelivered(lane(machineCancelled(), "kai-desktop")),
    ).toBe(false);
    // Delivered, then replayed and pending again: its handler succeeded.
    const replaying = lane(billingReplayed(), "billing");
    expect(Words.alreadyDelivered({ ...replaying, status: "pending" })).toBe(
      true,
    );
    // Delivered, then replayed and failed: the retry it needs is one press.
    expect(Words.alreadyDelivered({ ...replaying, status: "failed" })).toBe(
      false,
    );
  });
});
