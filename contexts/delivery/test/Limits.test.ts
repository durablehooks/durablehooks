/** What an environment was told: how long it keeps history, and refusals. */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration, Option } from "effect";
import { Intake, Limits } from "../src/domain/Limits.ts";

const now = DateTime.makeUnsafe("2026-12-11T12:00:00Z");
const later = DateTime.makeUnsafe("2027-01-01T00:00:00Z");

const told = (historyDays: number | null) =>
  new Limits({ intake: Intake.open, historyDays });

describe("Limits", () => {
  describe("how long history is kept", () => {
    test("the days told win over the deployment's", () => {
      expect(told(3).keep(Option.some(Duration.days(30)))).toEqual(
        Option.some(Duration.days(3)),
      );
      expect(told(90).keep(Option.some(Duration.days(30)))).toEqual(
        Option.some(Duration.days(90)),
      );
    });

    test("told none, the deployment's", () => {
      expect(told(null).keep(Option.some(Duration.days(30)))).toEqual(
        Option.some(Duration.days(30)),
      );
    });

    test("with neither, for good", () => {
      expect(Limits.none.keep(Option.none())).toEqual(Option.none());
    });

    test("days told where the deployment keeps everything", () => {
      expect(told(3).keep(Option.none())).toEqual(
        Option.some(Duration.days(3)),
      );
    });
  });

  describe("the intake", () => {
    test("refuses until its moment, and nothing after", () => {
      const intake = new Intake({ refuseUntil: later, refuseHeldUntil: null });
      expect(intake.refusedUntil(now)).toEqual(later);
      expect(intake.refusedUntil(later)).toBeNull();
      expect(intake.dropsHeld(now)).toBe(false);
    });

    test("drops held webhooks until its moment", () => {
      const intake = new Intake({ refuseUntil: null, refuseHeldUntil: later });
      expect(intake.dropsHeld(now)).toBe(true);
      expect(intake.dropsHeld(later)).toBe(false);
      expect(intake.refusedUntil(now)).toBeNull();
    });
  });

  test("the same limits told again are the same", () => {
    expect(told(3).sameAs(told(3))).toBe(true);
    expect(told(3).sameAs(told(4))).toBe(false);
    expect(told(null).sameAs(Limits.none)).toBe(true);
  });
});
