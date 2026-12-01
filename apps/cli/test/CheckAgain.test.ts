/**
 * `dh requests verify`: which form a call names, refused before the API is
 * called when it names neither or both, and what is said of each outcome
 * of one check, and of every held request checked as one line of counts.
 */
import { describe, expect, test } from "bun:test";
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import { RequestVerification } from "@durablehooks/api/Verdicts";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import {
  failed,
  HeaderFound,
  SignatureMatched,
  verified,
} from "@durablehooks/signatures/domain/Check";
import {
  NoMatch,
  NoSecret,
} from "@durablehooks/signatures/domain/FailureReason";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { Option, Result } from "effect";
import * as CheckAgain from "../src/CheckAgain.ts";

const id = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const delivery = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const key = new KeyLabel({ lastFour: "9f2c", standing: "current" });

const noMatch = new RequestVerification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: failed(
    [
      new SignatureMatched({
        compared: "signature",
        passed: false,
        matched: null,
        tried: [key],
      }),
    ],
    new NoMatch({ compared: "signature", tried: [key] }),
  ),
});
const noSecret = new RequestVerification({
  status: "failed",
  mode: "enforce",
  reason: "NoSecret",
  scheme: "stripe",
  check: failed([], new NoSecret()),
});
const passed = new RequestVerification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: verified(
    [new HeaderFound({ header: "stripe-signature", passed: true })],
    key,
  ),
});

const check = (
  outcome: RequestCheck["outcome"],
  verification: RequestVerification | null,
  deliveries: ReadonlyArray<DeliveryId> = [],
) =>
  new RequestCheck({
    requestId: id,
    source: "stripe",
    outcome,
    verification,
    deliveries,
  });

describe("CheckAgain.choose", () => {
  test("a request, or every held one, narrowed by source", () => {
    expect(
      CheckAgain.choose({
        id: Option.some(id),
        failed: false,
        source: Option.none(),
      }),
    ).toEqual(Result.succeed({ _tag: "One", id }));
    expect(
      CheckAgain.choose({
        id: Option.none(),
        failed: true,
        source: Option.some("stripe"),
      }),
    ).toEqual(Result.succeed({ _tag: "Held", source: Option.some("stripe") }));
  });

  test("neither, both, or --source with a request, is refused", () => {
    for (const input of [
      { id: Option.none(), failed: false, source: Option.none() },
      { id: Option.some(id), failed: true, source: Option.none() },
      { id: Option.some(id), failed: false, source: Option.some("stripe") },
    ]) {
      expect(Result.isFailure(CheckAgain.choose(input))).toBe(true);
    }
  });
});

describe("CheckAgain.one", () => {
  test("verified: delivered, with its deliveries", () => {
    expect(CheckAgain.one(check("verified", passed, [delivery]))).toBe(
      [
        `Checked ${id} again: verified (stripe), and delivered, with 1 delivery:`,
        `  ${delivery}`,
      ].join("\n"),
    );
  });

  test("verified and sent nowhere says so", () => {
    expect(CheckAgain.one(check("verified", passed))).toBe(
      [
        `Checked ${id} again: verified (stripe).`,
        "No connection sends stripe anywhere: it is stored and sent nowhere. `dh routing` shows the routing.",
      ].join("\n"),
    );
  });

  test("still held: why, the preset's hint, and what to do", () => {
    expect(CheckAgain.one(check("held", noMatch))).toBe(
      [
        `Checked ${id} again: still held, and not delivered.`,
        "  x  No signature matched the secret ending 9f2c.",
        "     Each Stripe endpoint has its own secret, test mode and live mode differ,",
        "     and `stripe listen` signs with a secret of its own.",
        "Set the source's secret with `dh secrets set stripe`, then check it again.",
      ].join("\n"),
    );
  });

  test("released: because its source no longer verifies, or now only reports", () => {
    expect(CheckAgain.one(check("released", null, [delivery]))).toBe(
      [
        `Checked ${id} again: released, and delivered, with 1 delivery:`,
        `  ${delivery}`,
        "Its source no longer verifies, so nothing holds it: it was delivered with no verdict.",
      ].join("\n"),
    );
    const reported = new RequestVerification({ ...noMatch, mode: "report" });
    expect(
      CheckAgain.one(check("released", reported, [delivery])).split("\n")[2],
    ).toBe(
      "It failed as stripe again, and was delivered anyway: its source now reports, and does not enforce.",
    );
  });

  test("released to nowhere: nothing is said to have been delivered", () => {
    const nowhere = CheckAgain.one(check("released", null));
    expect(nowhere).toContain(
      "Its source no longer verifies, so nothing holds it.",
    );
    expect(nowhere).not.toContain("delivered");
    const reported = new RequestVerification({ ...noMatch, mode: "report" });
    const reportedNowhere = CheckAgain.one(check("released", reported));
    expect(reportedNowhere).toContain(
      "It failed as stripe again, and is no longer held: its source now reports, and does not enforce.",
    );
    expect(reportedNowhere).not.toContain("delivered anyway");
  });

  test("not held: nothing was done, and why not", () => {
    expect(CheckAgain.one(check("notHeld", passed))).toBe(
      `${id} is not held, so nothing was done: it is verified.`,
    );
    expect(CheckAgain.one(check("notHeld", null))).toBe(
      `${id} is not held, so nothing was done: its source did not verify it.`,
    );
  });
});

describe("CheckAgain.summary", () => {
  test("every one verified, as the doc shows it", () => {
    const all = Array.from({ length: 50 }, () =>
      check("verified", passed, [delivery]),
    );
    expect(CheckAgain.summary(all, Option.some("stripe"))).toBe(
      "Checked 50 again: 50 verified and delivered.",
    );
    expect(CheckAgain.anyHeld(all)).toBe(false);
  });

  test("some still held: how many, and the commonest reason", () => {
    const all = [
      check("verified", passed, [delivery]),
      check("held", noMatch),
      check("held", noMatch),
      check("held", noSecret),
      check("released", null, [delivery]),
    ];
    expect(CheckAgain.summary(all, Option.none())).toBe(
      [
        "Checked 5 again: 1 verified and delivered, 1 released and delivered, 3 still held.",
        "Most still held: No signature matched the secret ending 9f2c. Each Stripe",
        "  endpoint has its own secret, test mode and live mode differ, and `stripe",
        "  listen` signs with a secret of its own.",
      ].join("\n"),
    );
    expect(CheckAgain.anyHeld(all)).toBe(true);
    // Delivered only where a connection gave it a delivery.
    expect(
      CheckAgain.summary(
        [check("verified", passed), check("released", null)],
        Option.none(),
      ),
    ).toBe(
      "Checked 2 again: 1 verified and sent nowhere, 1 released and sent nowhere.",
    );
  });

  test("nothing held, nothing to check", () => {
    expect(CheckAgain.summary([], Option.none())).toBe(
      "No request is held: there is nothing to check again.",
    );
    expect(CheckAgain.summary([], Option.some("github"))).toBe(
      "No request from github is held: there is nothing to check again.",
    );
  });
});
