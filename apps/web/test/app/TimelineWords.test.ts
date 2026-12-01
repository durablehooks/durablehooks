/**
 * Every sentence a request's timeline says (`domain/Timeline.ts`), as
 * plain functions: lengths of time, each stage's line, a lane's state, its
 * waits and marks, an attempt read out, who replayed, a signature
 * described and never its value, and what is chosen by default.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import * as Words from "../../src/app/domain/Timeline.ts";
import { now } from "./fixtures.ts";
import {
  attemptId,
  failedThenReplayed,
  heldThenReleased,
  machine,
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
  test("retrying: verified, sent to three, one retrying with its countdown", () => {
    const timeline = retrying();
    expect(Words.receivedLine(timeline.request)).toBe(
      "POST · 2.1 KB · application/json",
    );
    expect(Words.verifyLine(Words.verifyOf(timeline))).toBe(
      "Verified as Stripe",
    );
    expect(Words.routeLine(Words.routeOf(timeline), "stripe")).toBe(
      "Sent to 3 destinations",
    );
    expect(
      Words.deliverLine(Words.deliverOf(timeline), timeline.lanes, now),
    ).toBe("2 delivered, 1 retrying in 1 m 12 s");
  });

  test("held, then released by a check made again", () => {
    const timeline = heldThenReleased();
    const verify = Words.verifyOf(timeline);
    expect(Words.verifyLine(verify)).toBe("Held 41 m 12 s, then verified");
    const [arrival, again] = verify.checks;
    if (arrival === undefined || again === undefined) throw new Error();
    // Held is the stage's own line: the check says why.
    expect(Words.checkLine(arrival, names)).toBe("Signature did not match");
    expect(Words.checkLine(again, names)).toBe(
      "Checked again by Sam Rivera · verified, released",
    );
    expect(
      Words.deliverLine(Words.deliverOf(timeline), timeline.lanes, now),
    ).toBe("Delivered to 2 of 2");
  });

  test("not routed: every stage says why it did nothing", () => {
    const timeline = unrouted();
    expect(Words.verifyLine(Words.verifyOf(timeline))).toBe("Not verified");
    expect(Words.notVerified("shopify")).toEqual({
      text: "Not verified: {} does not verify its webhooks",
      code: "shopify",
    });
    expect(Words.routeLine(Words.routeOf(timeline), "shopify")).toBe(
      "No connection for shopify",
    );
    expect(Words.notRouted("shopify").text).toBe(
      "No connection sends {} anywhere",
    );
    expect(
      Words.deliverLine(Words.deliverOf(timeline), timeline.lanes, now),
    ).toBe("Skipped");
  });

  test("a held request is held at Verify, and skips Route", () => {
    expect(
      Words.routeLine(
        {
          _tag: "Route",
          state: "waiting",
          at: null,
          destinations: [],
          why: "held",
        },
        "stripe",
      ),
    ).toBe("Skipped");
    // Held on its first check, before any check made again.
    const verify = Words.verifyOf(heldThenReleased());
    const [arrival] = verify.checks;
    if (arrival === undefined) throw new Error();
    expect(Words.verifyLine({ ...verify, checks: [arrival] })).toBe("Held");
  });
});

describe("a lane", () => {
  test("says how it stands, and where it goes", () => {
    const [api, billing, laptop] = retrying().lanes;
    if (api === undefined || billing === undefined || laptop === undefined)
      throw new Error();
    expect(Words.laneLine(api)).toBe("Delivered");
    expect(Words.laneLine(billing)).toBe("Retrying · attempt 3 next");
    expect(Words.laneLine(laptop)).toBe("Delivered by your machine");
    expect(Words.laneAddress(laptop)).toBe(
      "dh listen · localhost:3000/api/stripe",
    );
    const [, deploys] = failedThenReplayed().lanes;
    if (deploys === undefined) throw new Error();
    expect(Words.laneLine(deploys)).toBe("Delivered after a replay");
    const [, waiting] = machine().lanes;
    if (waiting === undefined) throw new Error();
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
    expect(
      Words.nextLine(
        { _tag: "Next", at: DateTime.add(now, { seconds: 72 }) },
        now,
      ),
    ).toBe("next attempt in 1 m 12 s");
    expect(Words.nextLine({ _tag: "Next", at: T0 }, now)).toBe(
      "next attempt due now",
    );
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
    expect(Words.defaultChoice(failedThenReplayed())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(5, 6),
    });
    expect(Words.defaultChoice(machine())).toEqual({
      _tag: "Attempt",
      attemptId: attemptId(3, 1),
    });
  });

  test("the address's choice, unless it names an attempt this request lacks", () => {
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
});
