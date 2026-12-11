/**
 * A workspace's terms from its plan and what it used: the plan's
 * retention always; refused until the period's end on Free from 110%;
 * held webhooks not kept past ten times the allowance held, on any plan;
 * and the terms of no plan, which keep everything and refuse nothing.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { BillingPeriod } from "../src/domain/BillingPeriod.ts";
import * as Plan from "../src/domain/Plan.ts";
import { PeriodUsage, Terms } from "../src/domain/Terms.ts";

const period = BillingPeriod.containing(
  DateTime.makeUnsafe("2026-12-11T12:00:00Z"),
);
const end = DateTime.makeUnsafe("2027-01-01T00:00:00Z");

const used = (billable: number, requestsRejected = 0) =>
  new PeriodUsage({ billable, requestsRejected });

describe("Terms", () => {
  test("within the allowance: the plan's retention, and nothing refused", () => {
    expect(Terms.of(Plan.free, period, used(10_999))).toEqual(
      new Terms({
        historyDays: 3,
        refuseUntil: null,
        refuseHeldUntil: null,
      }),
    );
    expect(Terms.of(Plan.scale, period, used(0))).toEqual(
      new Terms({
        historyDays: 90,
        refuseUntil: null,
        refuseHeldUntil: null,
      }),
    );
  });

  test("Free from 110% is refused until the period ends", () => {
    expect(Terms.of(Plan.free, period, used(11_000)).refuseUntil).toEqual(end);
  });

  test("a paid plan past its allowance is not refused", () => {
    expect(Terms.of(Plan.pro, period, used(5_000_000)).refuseUntil).toBeNull();
  });

  test("held webhooks past ten times the allowance are not kept, on any plan", () => {
    expect(
      Terms.of(Plan.free, period, used(0, 100_000)).refuseHeldUntil,
    ).toBeNull();
    expect(
      Terms.of(Plan.free, period, used(0, 100_001)).refuseHeldUntil,
    ).toEqual(end);
    expect(
      Terms.of(Plan.pro, period, used(0, 2_500_001)).refuseHeldUntil,
    ).toEqual(end);
    // Held webhooks are not billable: they never refuse the rest.
    expect(
      Terms.of(Plan.free, period, used(0, 2_500_001)).refuseUntil,
    ).toBeNull();
  });

  test("the terms of no plan keep everything and refuse nothing", () => {
    expect(Terms.none).toEqual(
      new Terms({
        historyDays: null,
        refuseUntil: null,
        refuseHeldUntil: null,
      }),
    );
  });
});
