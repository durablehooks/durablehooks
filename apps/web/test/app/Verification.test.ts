/**
 * What the dashboard says of verification, as plain functions: a
 * verdict's mark and sentence, each step of a check, why one failed and
 * what to do, what checking again did, a source's state and steps, its
 * secret and where it goes on Connections, and every command it prints,
 * in tables.
 */
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { describe, expect, test } from "bun:test";
import { DateTime, Redacted, Schema } from "effect";
import * as CheckAgain from "../../src/app/domain/CheckAgain.ts";
import { keepOf } from "../../src/app/domain/Rolling.ts";
import * as RoutingCommands from "../../src/app/domain/RoutingCommands.ts";
import * as RoutingMap from "../../src/app/domain/RoutingMap.ts";
import * as SignatureCommands from "../../src/app/domain/SignatureCommands.ts";
import * as SourceSetup from "../../src/app/domain/SourceSetup.ts";
import * as Verdict from "../../src/app/domain/Verdict.ts";
import * as VerifySnippets from "../../src/app/domain/VerifySnippets.ts";
import * as Failure from "../../src/app/services/Failure.ts";
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import { RequestListEntry } from "@durablehooks/api/Verdicts";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { now, request, requestId, source, sourceSecret } from "./fixtures.ts";
import {
  checkedAgain,
  failures,
  passed,
  previous,
  verdict,
} from "./verdicts.ts";

describe("a verdict's mark", () => {
  test.each([
    ["not checked", null, null],
    ["verified", { status: "verified", mode: "enforce" }, "verified"],
    ["failed under enforce", { status: "failed", mode: "enforce" }, "held"],
    ["failed under report", { status: "failed", mode: "report" }, "delivered"],
  ] as const)("%s", (_, verification, mark) => {
    expect(Verdict.markOf(verification)).toBe(mark);
  });
});

describe("the verdict in a line", () => {
  test.each([
    [
      "verified with the current secret",
      verdict(passed()),
      "Verified as Stripe · secret ending 9f2c",
      "ending 9f2c",
    ],
    [
      "verified with the previous secret, while it is rolled",
      verdict(passed(previous)),
      "Verified as Stripe · previous secret ending 1a2b",
      "ending 1a2b · previous",
    ],
    ["held", verdict(failures.NoMatch), "Held · failed as Stripe", undefined],
    [
      "failed under report",
      verdict(failures.NoMatch, "report"),
      "Failed as Stripe · delivered (report mode)",
      undefined,
    ],
    [
      "a pattern written out",
      verdict(passed(), "enforce", "hmac"),
      "Verified as an HMAC signature · secret ending 9f2c",
      "ending 9f2c",
    ],
  ])("%s", (_, verification, said, secret) => {
    expect(Verdict.headline(verification)).toBe(said);
    expect(Verdict.matchedSecret(verification.check)).toBe(secret);
  });

  test("each mode says why it does what it does", () => {
    expect(Verdict.modeTips.enforce).toBe(
      "A webhook that fails its check is held, not delivered",
    );
    expect(Verdict.modeTips.report).toContain("x-durablehooks-verified: false");
  });
});

describe("why a check failed, and what to do", () => {
  test.each([
    [
      "NoSecret",
      "No signing secret was configured for this check.",
      undefined,
      /^Set the source's secret\. Copy the signing secret from Stripe: Developers, Webhooks/,
      true,
    ],
    [
      "MissingHeader",
      "No stripe-signature header. Is this sender Stripe?",
      undefined,
      /^Check that Stripe sends to this address/,
      false,
    ],
    [
      "MalformedHeader",
      "The stripe-signature header could not be read as Stripe writes it: it has no t= field.",
      undefined,
      /names the provider that sends to it\./,
      false,
    ],
    [
      "TimestampOutside",
      "Signed 10 minutes before it arrived; 5 minutes allowed.",
      "Stripe signs every attempt when it sends it, so a webhook sent again from a saved copy carries its old time.",
      /^Have the provider send it again, or send a fresh one/,
      false,
    ],
    [
      "NoMatch",
      "No signature matched the secret ending 9f2c, nor the previous one ending 1a2b.",
      "Each Stripe endpoint has its own secret, test mode and live mode differ, and `stripe listen` signs with a secret of its own.",
      /^Set the secret this sender signs with\./,
      true,
    ],
  ] as const)("%s", (tag, said, hint, remedy, fixable) => {
    const reason = Verdict.reasonOf(failures[tag]);
    expect(reason?._tag).toBe(tag);
    if (reason === undefined) return;
    expect(Verdict.reasonText(reason, "stripe")).toBe(said);
    expect(Verdict.hintOf(reason, "stripe")).toBe(hint);
    expect(Verdict.remedy(reason, "stripe")).toMatch(remedy);
    expect(Verdict.secretCouldFix(reason)).toBe(fixable);
    // The reason's tooltip: the hint, as typed, then what to do.
    expect(Verdict.reasonTip(reason, "stripe")).toBe(
      [hint?.replaceAll("`", ""), Verdict.remedy(reason, "stripe")]
        .filter((part) => part !== undefined)
        .join(" "),
    );
  });

  test("a hint names a command in backticks, which is set as code", () => {
    expect(Verdict.pieces("and `stripe listen` signs")).toEqual([
      { code: false, text: "and " },
      { code: true, text: "stripe listen" },
      { code: false, text: " signs" },
    ]);
  });
});

describe("each step of a check", () => {
  test("a check that passed, step by step, with the times it compared", () => {
    expect(
      Verdict.stepsOf(passed(previous)).map((step) => [
        step.passed,
        step.title,
        step.detail,
      ]),
    ).toEqual([
      [true, "Header found", "stripe-signature"],
      [true, "Signature read", "1 signature in stripe-signature"],
      // Its facts say the times and what is allowed.
      [true, "Timestamp within tolerance", ""],
      [true, "Signature matched", "previous secret ending 1a2b"],
    ]);
    expect(Verdict.stepsOf(passed())[2]?.facts).toEqual([
      { label: "Signed", value: "11:59:17 UTC" },
      { label: "Arrived", value: "11:59:19 UTC" },
      { label: "Signed before", value: "2 seconds" },
      { label: "Allowed", value: "5 minutes" },
    ]);
  });

  test.each([
    ["NoSecret", ["No secret"]],
    ["MissingHeader", ["Header missing"]],
    ["MalformedHeader", ["Header found", "Header unreadable"]],
    [
      "TimestampOutside",
      ["Header found", "Signature read", "Timestamp outside tolerance"],
    ],
    [
      "NoMatch",
      [
        "Header found",
        "Signature read",
        "Timestamp within tolerance",
        "No signature matched",
      ],
    ],
  ] as const)("%s stops at the step that failed", (tag, titles) => {
    const steps = Verdict.stepsOf(failures[tag]);
    expect(steps.map((step) => step.title)).toEqual([...titles]);
    expect(steps.at(-1)?.passed).toBe(false);
  });

  test("a signature that matched nothing names each secret tried by its last four", () => {
    expect(Verdict.stepsOf(failures.NoMatch).at(-1)?.detail).toBe(
      "Tried secret ending 9f2c, previous ending 1a2b",
    );
  });
});

describe("where a request's deliveries would be", () => {
  test.each([
    ["not checked", null, null],
    ["verified", { status: "verified", mode: "enforce" }, null],
    ["held", { status: "failed", mode: "enforce" }, "Held · not delivered"],
    [
      "failed under report",
      { status: "failed", mode: "report" },
      "Failed · delivered (report mode)",
    ],
  ] as const)("%s", (_, verification, title) => {
    expect(Verdict.deliveriesNote(verification)?.title ?? null).toBe(title);
  });
});

describe("what checking one request again did", () => {
  test.each([
    [
      "verified, and queued for delivery: never said to be delivered",
      checkedAgain("verified", verdict(passed()), 2),
      "success",
      "Verified, queued for delivery",
      "Passed as Stripe · 2 deliveries",
    ],
    [
      "verified, and sent nowhere",
      checkedAgain("verified", verdict(passed()), 0),
      "success",
      "Verified",
      "Passed as Stripe · no connection for stripe",
    ],
    [
      "released: its source no longer verifies",
      checkedAgain("released", null, 1),
      "success",
      "Released, queued for delivery",
      "Its source no longer verifies · 1 delivery",
    ],
    [
      "released: its source now reports",
      checkedAgain("released", verdict(failures.NoMatch, "report"), 1),
      "success",
      "Released, queued for delivery",
      "Failed as Stripe again, delivered (report mode) · 1 delivery",
    ],
    [
      "still held, for a reason a secret puts right",
      checkedAgain("held", verdict(failures.NoMatch)),
      "destructive",
      "Still held",
      "No signature matched the secret ending 9f2c, nor the previous one ending 1a2b. Set the source's secret, then check it again.",
    ],
    [
      "still held, for a reason no secret puts right",
      checkedAgain("held", verdict(failures.MissingHeader)),
      "destructive",
      "Still held",
      "No stripe-signature header. Is this sender Stripe? Check that Stripe sends to this address and signs what it sends. No secret passes a request without the header.",
    ],
    [
      "not held",
      checkedAgain("notHeld", verdict(passed())),
      "default",
      "Not held, so nothing was done",
      null,
    ],
    [
      "a test event still held: made to fail, so no secret is asked for",
      new RequestCheck({
        ...checkedAgain("held", verdict(failures.NoMatch)),
        test: true,
      }),
      "default",
      "Still held",
      "Test event · No signature matched the secret ending 9f2c, nor the previous one ending 1a2b.",
    ],
  ] as const)("%s", (_, check, tone, title, text) => {
    expect(CheckAgain.one(check)).toEqual({ tone, title, text });
  });

  // Beside the verdict the page shows: its reason box already says why.
  test.each([
    [
      "still held for the reason the page shows: not said twice",
      checkedAgain("held", verdict(failures.MissingHeader)),
      verdict(failures.MissingHeader),
      "Failed the same way again",
    ],
    [
      "still held for another reason than the page shows: the new one is said",
      checkedAgain("held", verdict(failures.NoMatch)),
      verdict(failures.NoSecret),
      "No signature matched the secret ending 9f2c, nor the previous one ending 1a2b. Set the source's secret, then check it again.",
    ],
    [
      "still held, and the page shows no verdict: the reason is said",
      checkedAgain("held", verdict(failures.MissingHeader)),
      null,
      "No stripe-signature header. Is this sender Stripe? Check that Stripe sends to this address and signs what it sends. No secret passes a request without the header.",
    ],
  ] as const)("%s", (_, check, shown, text) => {
    expect(CheckAgain.one(check, shown)).toEqual({
      tone: "destructive",
      title: "Still held",
      text,
    });
  });
});

describe("checking every held request again", () => {
  test("goes on from where each batch ends, until none is left or one moves nowhere", () => {
    const one = [checkedAgain("verified", verdict(passed()), 1)];
    expect(
      CheckAgain.nextFrom(undefined, { checked: one, next: requestId(5) }),
    ).toBe(requestId(5));
    expect(CheckAgain.nextFrom(undefined, { checked: one, next: null })).toBe(
      null,
    );
    expect(
      CheckAgain.nextFrom(requestId(5), { checked: one, next: requestId(5) }),
    ).toBe(null);
    expect(
      CheckAgain.nextFrom(undefined, { checked: [], next: requestId(5) }),
    ).toBe(null);
  });

  test("adds batches up, and says what they did and why most stay held", () => {
    const first = CheckAgain.add(CheckAgain.empty, [
      checkedAgain("verified", verdict(passed()), 1),
      checkedAgain("held", verdict(failures.TimestampOutside)),
    ]);
    const both = CheckAgain.add(first, [
      checkedAgain("verified", verdict(passed()), 1),
      checkedAgain("held", verdict(failures.TimestampOutside)),
      checkedAgain("held", verdict(failures.NoMatch)),
    ]);
    expect(both).toMatchObject({
      checked: 5,
      verified: 2,
      held: 3,
      queued: 2,
    });
    // Queued, never delivered: what the app answered comes after.
    expect(CheckAgain.summary(both, "stripe")).toEqual({
      tone: "warning",
      title: "Checked 5 again: 2 verified and queued, 3 still held.",
      text: "Most still held: Signed 10 minutes before it arrived; 5 minutes allowed. 2 deliveries queued. Responses show on each request.",
    });
    expect(
      CheckAgain.summary(
        CheckAgain.add(CheckAgain.empty, [
          checkedAgain("verified", verdict(passed()), 1),
        ]),
        "stripe",
      ),
    ).toEqual({
      tone: "success",
      title: "Checked 1 again: 1 verified and queued.",
      text: "1 delivery queued. Responses show on each request.",
    });
    // Delivered only where a connection gave it a delivery.
    expect(
      CheckAgain.summary(
        CheckAgain.add(CheckAgain.empty, [
          checkedAgain("verified", verdict(passed()), 1),
          checkedAgain("verified", verdict(passed())),
          checkedAgain("released", null),
        ]),
        "stripe",
      ).title,
    ).toBe(
      "Checked 3 again: 1 verified and queued, 1 verified and sent nowhere, 1 released and sent nowhere.",
    );
    // Test events held again are counted apart, and their reason (the
    // fault asked for) never leads, nor asks for a secret.
    const tests = CheckAgain.add(CheckAgain.empty, [
      new RequestCheck({
        ...checkedAgain("held", verdict(failures.NoMatch)),
        test: true,
      }),
      new RequestCheck({
        ...checkedAgain("held", verdict(failures.NoMatch)),
        test: true,
      }),
    ]);
    expect(CheckAgain.summary(tests, "stripe")).toEqual({
      tone: "success",
      title: "Checked 2 again: 2 test events still held.",
      text: null,
    });
    expect(CheckAgain.summary(CheckAgain.empty, "stripe").title).toBe(
      "No request from stripe is held",
    );
  });
});

describe("a source", () => {
  test.each([
    ["does not verify", source("linear"), undefined],
    [
      "verifies with no secret",
      source("stripe", { verify: "stripe" }),
      "Unsecured",
    ],
    [
      "failed everything in the last day",
      source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 4, failed: 4, held: 4 },
      }),
      "Failing",
    ],
    [
      "holds some now",
      source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 4, verified: 2, failed: 2 },
        heldNow: { count: 2, more: false },
      }),
      "Held",
    ],
    [
      "is in order",
      source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 4, verified: 4 },
      }),
      undefined,
    ],
  ] as const)("%s", (_, overview, alert) => {
    expect(SourceSetup.alertOf(overview)?._tag).toBe(alert);
  });

  test("requests held before the current secret stay actionable without labelling the new secret as failing", () => {
    const earlier = source("stripe", {
      verify: "stripe",
      secret: sourceSecret(),
      counts: { received: 1, failed: 1, held: 1 },
      lastFailure: {
        at: DateTime.makeUnsafe("2026-11-27T10:59:00Z"),
        requestId: request(1).id,
        reason: "NoSecret",
        held: true,
      },
      heldNow: { count: 1, more: false },
    });
    expect(SourceSetup.alertOf(earlier)?._tag).toBe("Held");
    expect(SourceSetup.standing(earlier)).toMatchObject({
      tone: "warning",
      label: "Held 1",
    });
  });

  test("says what needs attention as what becomes of its webhooks", () => {
    expect(
      SourceSetup.alertText(source("stripe", { verify: "stripe" }), {
        _tag: "Unsecured",
      }),
    ).toBe("Every webhook is held");
    expect(
      SourceSetup.alertText(
        source("github", { verify: "github", mode: "report" }),
        { _tag: "Unsecured" },
      ),
    ).toBe("Every webhook fails verification and is delivered anyway");
    expect(
      SourceSetup.alertText(source("stripe", { verify: "stripe" }), {
        _tag: "Failing",
        failed: 3,
      }),
    ).toBe("3 failed in the last day · none verified · held");
    expect(
      SourceSetup.heldCount(
        source("stripe", { heldNow: { count: 100, more: true } }),
      ),
    ).toBe("100+");
  });

  test.each([
    ["anyone", ""],
    ["durablehooks", " by Durablehooks"],
    ["key_01M8E3EC4TV8ZV9Y0EM9DK4201", " with an API key"],
    ["user_1", " by a member"],
  ])("set by %s", (setBy, words) => {
    expect(SourceSetup.byWhom(setBy)).toBe(words);
  });

  test("its steps are done as the environment sees them done", () => {
    const stripe = source("stripe", { verify: "stripe" });
    const set = source("stripe", { verify: "stripe", secret: sourceSecret() });
    const done = (
      overview: ReturnType<typeof source>,
      recent: ReadonlyArray<RequestListEntry> = [],
    ) =>
      SourceSetup.steps(overview, recent).map((step) => [step.id, step.done]);
    const held = request(1, { verification: verdict(failures.NoSecret) });
    const verified = request(2, { verification: verdict(passed()) });
    expect(done(stripe)).toEqual([
      ["address", false],
      ["secret", false],
      ["verified", false],
    ]);
    // A webhook from Stripe arrived, held for want of a secret.
    expect(done(stripe, [held])).toEqual([
      ["address", true],
      ["secret", false],
      ["verified", false],
    ]);
    expect(done(set, [verified, held])).toEqual([
      ["address", true],
      ["secret", true],
      ["verified", true],
    ]);
    const [, secret, last] = SourceSetup.steps(stripe, []);
    expect(secret?.title).toBe("Set the signing secret");
    expect(last?.title).toBe("Receive a verified webhook from Stripe");
  });

  test("a test event ticks no step: Durablehooks signed it with the secret it is checked with", () => {
    const set = source("stripe", {
      verify: "stripe",
      secret: sourceSecret(),
      // The day's counts include it.
      counts: { received: 1, verified: 1 },
    });
    const test = request(3, { verification: verdict(passed()), test: true });
    expect(
      SourceSetup.steps(set, [test]).map((step) => [step.id, step.done]),
    ).toEqual([
      ["address", false],
      ["secret", true],
      ["verified", false],
    ]);
    // The newest from the sender is past any test event.
    const sent = request(1, { verification: verdict(failures.NoMatch) });
    expect(SourceSetup.fromSender([test, sent])?.id).toBe(sent.id);
    expect(SourceSetup.fromSender([test])).toBeUndefined();
  });

  describe("its standing on its own screen", () => {
    const set = source("stripe", { verify: "stripe", secret: sourceSecret() });
    const on = (
      overview: ReturnType<typeof source>,
      recent: ReadonlyArray<RequestListEntry>,
      heldTests = false,
    ) =>
      SourceSetup.standingOnScreen(
        overview,
        SourceSetup.progress(overview, recent),
        heldTests,
      );

    test("says Verified only once a webhook from its sender has", () => {
      expect(SourceSetup.standing(set).label).toBe("Enforced");
      expect(on(set, [])).toEqual({
        tone: "warning",
        label: "Awaiting verification",
        fix: null,
      });
      // An unresolved request query cannot prove verification.
      expect(SourceSetup.standingOnScreen(set, undefined, false)).toEqual(
        SourceSetup.standing(set),
      );
      expect(
        on(set, [request(1, { verification: verdict(passed()) })]).label,
      ).toBe("Verified");
      // The sender failing with the secret in force is failing, though the
      // day's counts (a test event verified) leave the policy unalarmed.
      expect(
        on(set, [
          request(3, { verification: verdict(passed()), test: true }),
          request(2, { verification: verdict(failures.NoMatch) }),
        ]),
      ).toEqual({ tone: "destructive", label: "Failing", fix: "open" });
      // Something to put right is said as it is.
      const unsecured = source("stripe", { verify: "stripe" });
      expect(on(unsecured, [])).toEqual(SourceSetup.standing(unsecured));
    });

    test("faults sent on purpose never make it Failing or Held: it is still waiting", () => {
      // The day's counts include test events: four sent with a fault.
      const faulted = source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 4, failed: 4, held: 4 },
        heldNow: { count: 4, more: false },
      });
      expect(SourceSetup.standing(faulted).label).toBe("Failing");
      const heldTests = Array.from({ length: 4 }, (_, index) =>
        request(index + 1, {
          verification: verdict(failures.NoMatch),
          test: true,
        }),
      );
      expect(SourceSetup.heldOnlyTests(faulted, heldTests)).toBe(true);
      expect(on(faulted, [], true)).toEqual({
        tone: "warning",
        label: "Awaiting verification",
        fix: null,
      });
      // Held from the sender is said as held, test events beside it or not.
      const fromSender = request(9, {
        verification: verdict(failures.NoMatch),
      });
      expect(
        SourceSetup.heldOnlyTests(faulted, [fromSender, ...heldTests]),
      ).toBe(false);
      expect(on(faulted, [], false).label).toBe("Held 4");
      // Held ones not all seen are taken as real.
      expect(
        SourceSetup.heldOnlyTests(
          source("stripe", {
            verify: "stripe",
            secret: sourceSecret(),
            heldNow: { count: 9, more: false },
          }),
          heldTests,
        ),
      ).toBe(false);
      expect(SourceSetup.heldOnlyTests(faulted, undefined)).toBe(false);
    });

    test("held test events past the failures read are told apart by the sender's count", () => {
      // Six unsigned test events, more than the failures read shows.
      const tests = source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 6, failed: 6, held: 6 },
        heldNow: { count: 6, more: false },
        heldFromSender: { count: 0, more: false },
      });
      expect(SourceSetup.heldOnlyTests(tests, undefined)).toBe(true);
      expect(on(tests, [], true).label).toBe("Awaiting verification");
      // One from the sender among them: held, counting only the sender's.
      const mixed = source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        heldNow: { count: 7, more: false },
        heldFromSender: { count: 1, more: false },
      });
      expect(SourceSetup.heldOnlyTests(mixed, [])).toBe(false);
      expect(SourceSetup.senderHeld(mixed)).toEqual({ count: 1, more: false });
      expect(on(mixed, [], false).label).toBe("Held 1");
    });

    test("a sender still on the previous secret after a roll is said apart", () => {
      const rolled = source("stripe", {
        verify: "stripe",
        secret: sourceSecret("9f2c", [
          {
            lastFour: "1a2b",
            setAt: DateTime.makeUnsafe("2026-11-20T11:00:00Z"),
            setBy: "anyone",
            acceptedUntil: DateTime.makeUnsafe("2026-11-28T11:00:00Z"),
          },
        ]),
      });
      expect(
        on(rolled, [request(1, { verification: verdict(passed(previous)) })]),
      ).toEqual({ tone: "warning", label: "Previous secret", fix: null });
    });
  });

  describe("where its setup stands, from the sender's newest", () => {
    const stripe = source("stripe", { verify: "stripe" });
    // Set at 11:00; the fixtures' requests arrive at 11:59.
    const set = source("stripe", { verify: "stripe", secret: sourceSecret() });
    // Rolled at 11:00 to the secret ending b7e1, the one ending 9f2c (which
    // the fixtures' checks matched) kept for a day, or not at all.
    const rolledFrom = new KeyLabel({ lastFour: "9f2c", standing: "previous" });
    // Keys as checks name them now, by when their secret was set.
    const setAtNow = DateTime.makeUnsafe("2026-11-27T11:00:00Z");
    const currentSet = new KeyLabel({
      lastFour: "9f2c",
      standing: "current",
      setAt: setAtNow,
    });
    const earlierAlike = new KeyLabel({
      lastFour: "9f2c",
      standing: "current",
      setAt: DateTime.makeUnsafe("2026-11-01T09:00:00Z"),
    });
    const keptSet = new KeyLabel({
      lastFour: "9f2c",
      standing: "previous",
      setAt: DateTime.makeUnsafe("2026-11-20T11:00:00Z"),
    });
    const overlap = [
      {
        lastFour: "9f2c",
        setAt: DateTime.makeUnsafe("2026-11-20T11:00:00Z"),
        setBy: "anyone",
        acceptedUntil: DateTime.makeUnsafe("2026-11-28T11:00:00Z"),
      },
    ];
    const rolled = source("stripe", {
      verify: "stripe",
      secret: sourceSecret("b7e1"),
    });
    const rolledKeeping = source("stripe", {
      verify: "stripe",
      secret: sourceSecret("b7e1", overlap),
    });
    const before = (overrides: Partial<RequestListEntry>) =>
      request(9, {
        receivedAt: DateTime.makeUnsafe("2026-11-27T10:30:00Z"),
        ...overrides,
      });
    const generated = request(3, {
      verification: verdict(passed()),
      test: true,
    });
    const generatedFault = request(5, {
      verification: verdict(failures.NoMatch),
      test: true,
    });
    const verified = request(2, { verification: verdict(passed()) });
    const failed = request(1, { verification: verdict(failures.NoMatch) });
    const unchecked = request(4, { verification: null });
    // Before the roll: one verified with the old secret, then one failed.
    const oldGood = request(8, {
      receivedAt: DateTime.makeUnsafe("2026-11-27T10:00:00Z"),
      verification: verdict(passed()),
    });
    const oldBad = before({ verification: verdict(failures.NoMatch) });
    const tagOf = (
      overview: ReturnType<typeof source>,
      recent: ReadonlyArray<RequestListEntry>,
    ): ReadonlyArray<unknown> => {
      const progress = SourceSetup.progress(overview, recent);
      switch (progress._tag) {
        case "NeedsSecret":
          return [progress._tag, progress.arrived];
        case "Waiting":
          return [progress._tag, progress.earlier?.id ?? null, progress.tests];
        case "Previous":
          return [progress._tag, progress.newest.id, progress.lastFour];
        case "Rejected":
          return [progress._tag, progress.newest.id, progress.verifiedBefore];
        case "Verified":
          return [progress._tag, progress.newest.id, progress.proven];
      }
    };

    test.each<
      [
        string,
        ReturnType<typeof source>,
        ReadonlyArray<RequestListEntry>,
        ReadonlyArray<unknown>,
      ]
    >([
      ["no secret, nothing yet", stripe, [], ["NeedsSecret", false]],
      [
        "no secret, the sender arrived",
        stripe,
        [failed],
        ["NeedsSecret", true],
      ],
      // The journey reported: connected by sign-in, nothing from it yet.
      ["a secret, nothing yet", set, [], ["Waiting", null, false]],
      ["a secret, only test events", set, [generated], ["Waiting", null, true]],
      [
        "a secret, only faults sent on purpose",
        set,
        [generatedFault, generated],
        ["Waiting", null, true],
      ],
      // As the sender's read gives it: test events left out, and only the
      // day's count says one came.
      [
        "a secret, a test event counted but not read",
        source("stripe", {
          verify: "stripe",
          secret: sourceSecret(),
          counts: { received: 1, verified: 1 },
        }),
        [],
        ["Waiting", null, true],
      ],
      [
        "a secret set after the newest failed",
        set,
        [before({ verification: verdict(failures.NoSecret) })],
        ["Waiting", requestId(9), false],
      ],
      [
        "failing with the secret in force",
        set,
        [generated, failed],
        ["Rejected", requestId(1), false],
      ],
      [
        "verified, then a newer one with a wrong signature",
        set,
        [failed, verified],
        ["Rejected", requestId(1), true],
      ],
      ["verified", set, [verified], ["Verified", requestId(2), true]],
      [
        "verified, then faults sent on purpose",
        set,
        [generatedFault, verified],
        ["Verified", requestId(2), true],
      ],
      [
        "not checked since one verified",
        set,
        [unchecked, verified],
        ["Verified", requestId(4), false],
      ],
      [
        "only one not checked",
        set,
        [unchecked],
        ["Waiting", requestId(4), false],
      ],
      // Rolled with no overlap: what verified before proves nothing of the
      // new secret, and stays as history.
      [
        "verified before a roll, then rolled",
        rolled,
        [oldGood],
        ["Waiting", requestId(8), false],
      ],
      [
        "verified, then failed, before a roll, then rolled",
        rolled,
        [oldBad, oldGood],
        ["Waiting", requestId(9), false],
      ],
      [
        "rolled, then the sender still signing with the old secret",
        rolled,
        [failed, oldGood],
        ["Rejected", requestId(1), false],
      ],
      [
        "rolled keeping the old one, and the sender still on it",
        rolledKeeping,
        [request(1, { verification: verdict(passed(rolledFrom)) })],
        ["Previous", requestId(1), "9f2c"],
      ],
      [
        "rolled keeping the old one, and the sender on the new one",
        rolledKeeping,
        [
          request(1, {
            verification: verdict(
              passed(new KeyLabel({ lastFour: "b7e1", standing: "current" })),
            ),
          }),
          oldGood,
        ],
        ["Verified", requestId(1), true],
      ],
      [
        "verified before a roll keeping the old one, nothing since",
        rolledKeeping,
        [oldGood],
        ["Waiting", requestId(8), false],
      ],
      // Rolled to another secret ending in the same four: a check names
      // its key by when it was set, so the old one never proves the new.
      [
        "rolled to a secret ending alike, then the sender on the old one",
        set,
        [request(1, { verification: verdict(passed(earlierAlike)) })],
        ["Waiting", requestId(1), false],
      ],
      [
        "rolled to a secret ending alike, then the sender on the new one",
        set,
        [request(1, { verification: verdict(passed(currentSet)) })],
        ["Verified", requestId(1), true],
      ],
      // Held before the secret was set, then checked again with it: the
      // sender signed it with the secret in force.
      [
        "held before the secret, checked again with it",
        set,
        [before({ verification: verdict(passed(currentSet)) })],
        ["Verified", requestId(9), true],
      ],
      // Stored before checks said when a secret was set: proof only once
      // it arrived after the secret in force was set.
      [
        "a check from before set times, arrived since the secret",
        set,
        [verified],
        ["Verified", requestId(2), true],
      ],
      [
        "a check from before set times, arrived before the secret",
        set,
        [before({ verification: verdict(passed()) })],
        ["Waiting", requestId(9), false],
      ],
      [
        "rolled keeping the old one, matched by when it was set",
        rolledKeeping,
        [request(1, { verification: verdict(passed(keptSet)) })],
        ["Previous", requestId(1), "9f2c"],
      ],
      // A success with the kept secret sits between: an older one with the
      // secret in force still says it stopped, not that it never started.
      [
        "verified with the new one, then the old one, then failed",
        rolledKeeping,
        [
          failed,
          request(2, { verification: verdict(passed(keptSet)) }),
          request(3, {
            verification: verdict(
              passed(
                new KeyLabel({
                  lastFour: "b7e1",
                  standing: "current",
                  setAt: setAtNow,
                }),
              ),
            ),
          }),
        ],
        ["Rejected", requestId(1), true],
      ],
      // The kept secret has expired: what it verified proves nothing now.
      [
        "verified with the kept secret, which has since expired",
        rolled,
        [request(1, { verification: verdict(passed(keptSet)) })],
        ["Waiting", requestId(1), false],
      ],
    ])("%s", (_, overview, recent, expected) => {
      expect(tagOf(overview, recent)).toEqual(expected);
      expect(SourceSetup.setUp(SourceSetup.progress(overview, recent))).toBe(
        expected[0] === "Verified",
      );
    });

    test("is never read from how a person arrived: a secret set by Durablehooks waits like any other", () => {
      const connected = source("polar", {
        verify: "polar",
        secret: { ...sourceSecret(), setBy: "durablehooks" },
      });
      expect(SourceSetup.progress(connected, [])._tag).toBe("Waiting");
    });
  });

  test("the checks at the provider never tell a person to add an endpoint", () => {
    const polar = source("polar", {
      verify: "polar",
      secret: sourceSecret("k7q2"),
    });
    const checks = SourceSetup.senderChecks(polar.verify, sourceSecret("k7q2"));
    expect(checks).toEqual([
      {
        id: "endpoint",
        title: "One endpoint at Polar sends to this address",
        detail: "In Polar: Settings, Webhooks",
      },
      {
        id: "secret",
        title: "Its signing secret ends k7q2",
        detail:
          "In Polar: Settings, Webhooks, select your endpoint, Copy Secret",
      },
      {
        id: "event",
        title: "Polar has sent an event to it",
        detail: undefined,
      },
    ]);
    for (const check of checks) {
      expect(`${check.title} ${check.detail ?? ""}`).not.toMatch(
        /\b(Add|Create)\b/,
      );
    }
  });

  test.each([
    ["stripe", "In Stripe: Developers, Webhooks"],
    ["polar", "In Polar: Settings, Webhooks"],
    ["shopify", "In Shopify: Settings, Notifications, Webhooks"],
    [
      "github",
      "In GitHub: the repository's or organization's Settings, Webhooks",
    ],
    ["gitlab", "In GitLab: the project's or group's Settings, Webhooks"],
    ["svix", "In Svix: the sender's webhooks portal"],
  ])("where %s lists its endpoints", (name, where) => {
    expect(
      SourceSetup.endpointsWhere(source(name, { verify: name }).verify),
    ).toBe(where);
  });

  test.each([
    ["stripe", "In Stripe: Developers, Webhooks, Add destination"],
    [
      "github",
      "In GitHub: the repository's or organization's Settings, Webhooks, Add webhook, Payload URL",
    ],
  ])("where %s's address goes", (name, where) => {
    expect(
      SourceSetup.addressWhere(source(name, { verify: name }).verify),
    ).toBe(where);
  });

  test("a source with no one place for its address, or no preset, is told none", () => {
    expect(SourceSetup.addressWhere(null)).toBeUndefined();
    const standard = source("svix", { verify: "standard-webhooks" }).verify;
    expect(SourceSetup.addressWhere(standard)).toBeUndefined();
  });

  test("where the provider shows its secret, and what it looks like where the placeholder does not say", () => {
    expect(
      SourceSetup.secretTip(source("stripe", { verify: "stripe" }).verify),
    ).toBe("In Stripe: Developers, Webhooks, your endpoint, Signing secret");
    expect(
      SourceSetup.secretTip(source("github", { verify: "github" }).verify),
    ).toBe(
      "In GitHub: the repository's or organization's Settings, Webhooks, your webhook, Secret; the text you typed when you made the webhook",
    );
    expect(SourceSetup.secretTip(null)).toBeUndefined();
  });
});

describe("every command the dashboard prints about verification", () => {
  const local = {
    signIn: false,
    environmentId: "env_00000000000000000000000000",
  };
  const other = {
    signIn: false,
    environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  };
  const hosted = {
    signIn: true,
    environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  };

  test.each([
    [
      SignatureCommands.setSecret(local, "stripe"),
      "dh secrets set stripe --local",
    ],
    [
      SignatureCommands.setSecret(other, "stripe"),
      "dh secrets set stripe --local -e env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    ],
    [
      SignatureCommands.setSecret(hosted, "stripe"),
      "dh secrets set stripe -e env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    ],
    [
      SignatureCommands.rollSecret(local, "stripe"),
      "dh secrets roll stripe --keep 24h --local",
    ],
    [
      SignatureCommands.revealDestination(local, "app"),
      "dh secrets reveal --destination app --local",
    ],
    [
      SignatureCommands.rollDestination(hosted, "app"),
      "dh secrets roll --destination app --keep 24h -e env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    ],
    [SignatureCommands.trigger(local, "stripe"), "dh trigger stripe --local"],
    [
      SignatureCommands.trigger(local, "stripe", "invoice.paid", "stale"),
      "dh trigger stripe invoice.paid --fault stale --local",
    ],
    [
      SignatureCommands.triggerList(local, "stripe"),
      "dh trigger stripe --list --local",
    ],
    [
      SignatureCommands.verifyRequest(local, "req_01M8E3EC4TV8ZV9Y0EM9DK4201"),
      "dh requests verify req_01M8E3EC4TV8ZV9Y0EM9DK4201 --local",
    ],
    [
      SignatureCommands.verifyHeld(hosted, "stripe"),
      "dh requests verify --failed --source stripe -e env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    ],
  ])("%s", (command, expected) => {
    expect(command).toBe(expected);
  });

  test("dh verify, with the headers the check read as they arrived, quoted for a shell", () => {
    expect(
      SignatureCommands.verifyLocally({
        scheme: "stripe",
        source: "stripe",
        receivedAt: "2026-11-27T11:59:19.000Z",
        headers: {
          "stripe-signature": 't=1,v1="$x"',
          "content-type": "application/json",
        },
      }),
    ).toBe(
      [
        "dh verify --as stripe --secret-env STRIPE_SECRET \\",
        "  --at 2026-11-27T11:59:19.000Z \\",
        '  -H "stripe-signature: t=1,v1=\\"\\$x\\"" \\',
        "  -d @body.json",
      ].join("\n"),
    );
    // `--as` takes a preset's name: a pattern written out has none.
    expect(
      SignatureCommands.verifyLocally({
        scheme: "hmac",
        source: "orders",
        receivedAt: "2026-11-27T11:59:19.000Z",
        headers: {},
      }),
    ).toBeUndefined();
    expect(SignatureCommands.secretVariable("my-shop.eu")).toBe(
      "MY_SHOP_EU_SECRET",
    );
  });

  test("the config file's lines, as dh secrets set prints them", () => {
    expect(SignatureCommands.verifySnippet("stripe")).toBe(
      '  sources: { "stripe": { verify: "stripe" } },',
    );
    expect(SignatureCommands.verifySnippet("orders")).toBe(
      '  sources: { "orders": { verify: "<stripe | github | shopify | standard-webhooks | svix | gitlab | polar>" } },',
    );
    expect(SignatureCommands.enforceSnippet("payments", "github")).toBe(
      '  sources: { "payments": { verify: "github" } },',
    );
    expect(SignatureCommands.enforceSnippet("payments", "stripe", 300)).toBe(
      '  sources: { "payments": { verify: "stripe" } },',
    );
    expect(SignatureCommands.enforceSnippet("payments", "stripe", 600)).toBe(
      '  sources: { "payments": { verify: { as: "stripe", toleranceSeconds: 600 } } },',
    );
    expect(SignatureCommands.enforceSnippet("orders", null)).toBeUndefined();
    // A name with `-`, or that starts with a digit, is still a key that reads.
    for (const line of [
      SignatureCommands.verifySnippet("stripe-prod"),
      SignatureCommands.enforceSnippet("2nd-shop", "shopify") ?? "",
      SignatureCommands.enforceSnippet("stripe-eu", "stripe", 600) ?? "",
    ]) {
      const { sources } = new Function(`return {${line}}`)() as {
        readonly sources: Record<string, unknown>;
      };
      expect(Object.keys(sources)).toHaveLength(1);
    }
  });
});

describe("verify in your code", () => {
  test("each snippet reads the secret from the variable it names, and holds none", () => {
    for (const snippet of VerifySnippets.snippets) {
      expect(snippet.code).toContain(VerifySnippets.variable);
      expect(snippet.code).not.toMatch(/whsec_[A-Za-z0-9+/]{8,}/);
    }
    expect(VerifySnippets.snippets.map((snippet) => snippet.id)).toEqual([
      "node",
      "python",
      "go",
      "ruby",
      "hmac",
    ]);
  });
});

describe("how long a rolled secret is kept", () => {
  test.each([
    ["0", 0],
    ["3600", 3_600],
    ["86400", 86_400],
    ["604800", 604_800],
    ["99", 0],
    ["", 0],
  ])("%s", (sent, seconds) => {
    expect(keepOf(sent)).toBe(seconds);
  });
});

describe("the API's refusals, said plainly", () => {
  test.each([
    [
      {
        _tag: "RequestHeld",
        id: "req_1",
        message: "This request failed verification and is held.",
      },
      "This request failed verification and is held.",
    ],
    [
      { _tag: "InvalidSecret", message: "a Stripe secret starts with whsec_" },
      "That secret cannot be used: a Stripe secret starts with whsec_.",
    ],
    [
      {
        _tag: "TooManySecrets",
        kind: "source",
        name: "stripe",
        max: 3,
        freeAt: "2026-11-28T12:00:00.000Z",
      },
      "Too many secrets: 3 at most, the current one included. Roll without keeping the current one, or wait until 2026-11-28 12:00:00 UTC.",
    ],
    [
      { _tag: "EnvironmentPaused" },
      "This environment is suspended. It receives nothing until it is resumed.",
    ],
    [
      { _tag: "SecretNotFound", kind: "source", name: "stripe" },
      "There is no secret to remove: none is set.",
    ],
  ])("%j", (error, message) => {
    expect(Failure.from(error)).toMatchObject({ reason: "refused", message });
  });

  test("a hosted connection to localhost points at the dashboard's machine choice", () => {
    const refusal = Failure.from({
      _tag: "InvalidDestination",
      kind: "this-machine",
      message: 'give the destination via: "listen"',
    });
    expect(refusal.message).toContain("On my machine");
    expect(refusal.message).toContain("Get started");
    expect(refusal.message).not.toContain("via:");
    expect(
      Failure.from({
        _tag: "InvalidDestination",
        kind: "private",
        message: "private network",
      }).message,
    ).toBe("private network");
  });

  test("a secret is never part of what is said", () => {
    const said = Failure.from({
      _tag: "InvalidSecret",
      message: "it is not base64",
      secret: Redacted.make("whsec_x"),
    });
    expect(said.message).not.toContain("whsec_x");
  });
});

describe("the snippet with no library", () => {
  test("verifies a body that is not text, hashing its bytes as they arrived", async () => {
    const { createHmac } = await import("node:crypto");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const snippet = VerifySnippets.snippets.find((each) => each.id === "hmac");
    if (snippet === undefined) throw new Error("no hmac snippet");
    const key = Buffer.from("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "base64");
    process.env[VerifySnippets.variable] = `whsec_${key.toString("base64")}`;
    const file = join(mkdtempSync(join(tmpdir(), "snippet-")), "verify.mjs");
    writeFileSync(file, snippet.code);
    const { verify } = (await import(file)) as {
      readonly verify: (
        rawBody: Buffer,
        headers: Record<string, string>,
      ) => boolean;
    };
    // Not UTF-8: interpolated into a string, these bytes would change.
    const body = Buffer.from([0xff, 0xfe, 0x7b, 0x80]);
    const id = "msg_1";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", key)
      .update(`${id}.${timestamp}.`)
      .update(body)
      .digest("base64");
    expect(
      verify(body, {
        "webhook-id": id,
        "webhook-timestamp": timestamp,
        "webhook-signature": `v1,${signature}`,
      }),
    ).toBe(true);
  });
});

describe("a source's secret on Connections, the provider's", () => {
  const stripe = source("s", { verify: "stripe" }).verify;
  test.each([
    [
      "a preset's, by the provider's own name for it",
      stripe,
      "Stripe signing secret",
    ],
    [
      "a preset whose provider calls it a secret",
      source("s", { verify: "github" }).verify,
      "GitHub secret",
    ],
    [
      "a source that verifies with a pattern",
      stripe === null ? null : { ...stripe, preset: null, pattern: "hmac" },
      "Secret",
    ],
  ] as const)("%s", (_, verify, label) => {
    expect(SourceSetup.ownSecretLabel(verify)).toBe(label);
  });

  test.each([
    [
      "set: which one, by its last four",
      source("stripe", { verify: "stripe", secret: sourceSecret("a2ed") }),
      { _tag: "Set", label: "Stripe signing secret", lastFour: "a2ed" },
    ],
    [
      "missing under enforce: every webhook is held",
      source("stripe", { verify: "stripe" }),
      {
        _tag: "Missing",
        mode: "enforce",
        text: "Every webhook held",
      },
    ],
    [
      "missing under report: every webhook fails, and still goes",
      source("github", { verify: "github", mode: "report" }),
      {
        _tag: "Missing",
        mode: "report",
        text: "Every webhook fails, delivered anyway",
      },
    ],
    [
      "a source that does not verify has no use for one",
      source("plain"),
      { _tag: "Unchecked", text: "Not checked: delivered as it arrives" },
    ],
  ] as const)("%s", (_, overview, state) => {
    expect(SourceSetup.secretState(overview)).toMatchObject(state);
  });
});

describe("where webhooks go, the map at the top of Connections", () => {
  const definition = (input: unknown) =>
    Schema.decodeUnknownSync(RoutingDefinition)(input);

  test("each source routing names, by name, with its destinations as connected", () => {
    expect(
      RoutingMap.mapOf(
        definition({
          destinations: {
            app: { url: "https://app.acme.test/hooks" },
            laptop: { url: "http://localhost:3000/hooks", via: "listen" },
            audit: { url: "https://audit.acme.test/in" },
          },
          connections: [
            { source: "stripe", destination: "app" },
            { source: "stripe", destination: "laptop" },
            { source: "github", destination: "app" },
          ],
          sources: { shopify: { verify: "shopify" } },
        }),
      ),
    ).toEqual([
      { source: "github", destinations: [{ name: "app", listen: false }] },
      { source: "shopify", destinations: [] },
      {
        source: "stripe",
        destinations: [
          { name: "app", listen: false },
          { name: "laptop", listen: true },
        ],
      },
    ]);
  });

  test("names the destinations nothing is sent to", () => {
    const routing = definition({
      destinations: {
        app: { url: "https://app.acme.test/hooks" },
        audit: { url: "https://audit.acme.test/in" },
        billing: { url: "https://billing.acme.test/in" },
      },
      connections: [{ source: "stripe", destination: "app" }],
    });
    expect(RoutingMap.unconnected(routing)).toEqual(["audit", "billing"]);
    expect(RoutingMap.unconnectedText(["audit"])).toBe(
      "Nothing is sent to audit: no source is connected to it.",
    );
    expect(RoutingMap.unconnectedText(["audit", "billing", "crm"])).toBe(
      "Nothing is sent to audit, billing or crm: no source is connected to them.",
    );
  });

  test("no routing is no map", () => {
    expect(
      RoutingMap.mapOf(definition({ destinations: {}, connections: [] })),
    ).toEqual([]);
  });
});

describe("every command and line the dashboard prints about routing", () => {
  const local = {
    signIn: false,
    environmentId: "env_00000000000000000000000000",
  };
  const other = {
    signIn: false,
    environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  };
  const hosted = {
    signIn: true,
    environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  };

  test.each([
    [RoutingCommands.apply(local), "dh apply --local"],
    [
      RoutingCommands.apply(other),
      "dh apply --local -e env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    ],
    [
      RoutingCommands.apply(hosted),
      "dh apply -e env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    ],
    [
      RoutingCommands.connectionLine({ source: "shopify", destination: "app" }),
      '    { source: "shopify", destination: "app" },',
    ],
    [
      RoutingCommands.destinationLine("app", {
        url: "https://app.acme.test/hooks",
      }),
      '    app: { url: "https://app.acme.test/hooks" },',
    ],
    [
      RoutingCommands.destinationLine("app-2", {
        url: "http://localhost:3000/webhooks",
        via: "listen",
      }),
      '    "app-2": { url: "http://localhost:3000/webhooks", via: "listen" },',
    ],
    [
      RoutingCommands.destinationLine("audit", {
        url: "https://audit.acme.test/in",
        timeoutSeconds: 5,
      }),
      '    audit: { url: "https://audit.acme.test/in", timeoutSeconds: 5 },',
    ],
    [
      RoutingCommands.destinationLine("audit", {
        url: "https://audit.acme.test/in",
        retries: 0,
      }),
      '    audit: { url: "https://audit.acme.test/in", retries: 0 },',
    ],
  ])("%s", (printed, expected) => {
    expect(printed).toBe(expected);
  });

  test("the lines are ones the config file takes, as dh apply checks it", () => {
    // An entry as JSON: its keys quoted, its trailing comma dropped.
    const json = (line: string): unknown =>
      JSON.parse(
        line
          .trim()
          .replace(/,$/, "")
          .replace(/([\w$]+):(?=\s)/g, '"$1":'),
      );
    const destination = RoutingCommands.destinationLine("app-2", {
      url: "http://localhost:3000/webhooks",
      via: "listen",
    });
    const connection = RoutingCommands.connectionLine({
      source: "shopify",
      destination: "app-2",
    });
    const decoded = Schema.decodeUnknownSync(RoutingDefinition)({
      destinations: json(`{ ${destination.trim().replace(/,$/, "")} }`),
      connections: [json(connection)],
    });
    expect({ ...decoded.destinations["app-2"] }).toEqual({
      url: "http://localhost:3000/webhooks",
      via: "listen",
    } as never);
    expect(decoded.connections.map((each) => ({ ...each }))).toEqual([
      { source: "shopify", destination: "app-2" } as never,
    ]);
  });
});

describe("a source's standing, and what puts it right", () => {
  test.each([
    [
      "not in routing",
      source("shopify", { inRouting: false, destinations: [] }),
      { tone: "none", label: "Not connected", fix: "route" },
    ],
    [
      "does not verify",
      source("github"),
      { tone: "none", label: "Not verified", fix: "verify" },
    ],
    [
      "verifies, with no secret",
      source("stripe", { verify: "stripe" }),
      { tone: "destructive", label: "No secret", fix: "secret" },
    ],
    [
      "everything it sent failed",
      source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 4, failed: 4 },
      }),
      { tone: "destructive", label: "Failing", fix: "open" },
    ],
    [
      "some held",
      source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 9, verified: 7, failed: 2 },
        heldNow: { count: 100, more: true },
      }),
      { tone: "warning", label: "Held 100+", fix: "open" },
    ],
    [
      "verified",
      source("stripe", {
        verify: "stripe",
        secret: sourceSecret(),
        counts: { received: 3, verified: 3 },
      }),
      { tone: "success", label: "Enforced", fix: null },
    ],
    [
      "report mode records failures without blocking delivery",
      source("github", {
        verify: "github",
        mode: "report",
        secret: sourceSecret(),
      }),
      { tone: "none", label: "Report only", fix: null },
    ],
  ] as const)("%s", (_, overview, expected) => {
    expect(SourceSetup.standing(overview)).toEqual(expected);
  });

  test.each([
    ["verify", "short", "Set up"],
    ["verify", "whole", "Set up verification"],
    ["secret", "whole", "Set secret"],
    ["open", "short", "Open"],
    ["route", "whole", "Add to config"],
  ] as const)("%s, with %s room, is %s", (fix, room, words) => {
    expect(SourceSetup.fixWords(fix, room)).toBe(words);
  });
});

describe("the map's sides and words", () => {
  const definition = (input: unknown) =>
    Schema.decodeUnknownSync(RoutingDefinition)(input);
  const routing = definition({
    destinations: {
      app: { url: "https://app.acme.test/hooks" },
      audit: { url: "https://audit.acme.test/in" },
      billing: { url: "https://billing.acme.test/in" },
      laptop: { url: "http://localhost:3000/hooks", via: "listen" },
    },
    connections: [
      { source: "stripe", destination: "billing" },
      { source: "stripe", destination: "app" },
      { source: "github", destination: "laptop" },
      { source: "github", destination: "app" },
    ],
    sources: { shopify: { verify: "shopify" } },
  });

  test("destinations in the order the sources reach them, then the ones none reaches", () => {
    const rows = RoutingMap.mapOf(routing);
    expect(
      RoutingMap.destinationsOf(routing, rows).map((each) => each.name),
    ).toEqual(["laptop", "app", "billing", "audit"]);
    expect(
      RoutingMap.destinationsOf(routing, rows).find(
        (each) => each.name === "laptop",
      )?.listen,
    ).toBe(true);
  });

  test("the routes in words, for whoever cannot see the lines", () => {
    expect(RoutingMap.routesText(RoutingMap.mapOf(routing))).toBe(
      "github goes to laptop and app; shopify goes nowhere; stripe goes to billing and app.",
    );
    expect(RoutingMap.routesText([])).toBe("");
  });

  test("the few sources routing does not name it draws, the busiest first", () => {
    // By name, as the sources' overview sends them.
    const listed = [
      { name: "alpha", inRouting: false, counts: { received: 2 } },
      { name: "delta", inRouting: false, counts: { received: 9 } },
      { name: "gamma", inRouting: false, counts: { received: 1 } },
      { name: "kappa", inRouting: false, counts: { received: 9 } },
      { name: "stripe", inRouting: true, counts: { received: 40 } },
      { name: "zeta", inRouting: false, counts: { received: 12 } },
    ];
    // zeta is the busiest; delta and kappa tie, and go by name.
    expect(RoutingMap.unroutedOf(listed)).toEqual(["zeta", "delta", "kappa"]);
    expect(RoutingMap.unroutedShown).toBe(3);
  });
});
