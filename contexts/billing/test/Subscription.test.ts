import { expect, test } from "bun:test";
import { DateTime } from "effect";
import { Catalog } from "../src/domain/Plan.ts";
import * as B from "../src/domain/Subscription.ts";

const start = Date.UTC(2026, 11, 11, 23, 18);
const end = Date.UTC(2027, 0, 11, 23, 18);
const sub = {
  id: "sub",
  plan: "pro",
  start,
  end,
  status: "past_due",
  cancel: false,
  next: null,
} as const;

test("past due keeps paid access, revocation keeps only history for fourteen days", () => {
  const active = B.reconcile(B.empty, sub, start);
  expect(B.effective(active, Catalog.standard, end).name).toBe("pro");
  const lapse = B.reconcile(active, null, end);
  const repeated = B.reconcile(lapse, null, end + 1000);
  expect(B.effective(repeated, Catalog.standard, end).name).toBe("free");
  expect(
    B.effective(repeated, Catalog.standard, end + 14 * 86400000 - 1)
      .historyDays,
  ).toBe(30);
  expect(
    B.effective(repeated, Catalog.standard, end + 14 * 86400000).historyDays,
  ).toBe(3);
  expect(B.reconcile(repeated, sub, end + 1000).grace).toBeNull();
});
test("adjacent periods share one exclusive hour boundary", () => {
  const p = B.period({ ...B.empty, subscription: sub }, start);
  expect(DateTime.toEpochMillis(p.start)).toBe(start);
  expect(B.hourAtOrAfter(start)).toBe(Date.UTC(2026, 11, 12));
  expect(B.hourAtOrAfter(end)).toBe(Date.UTC(2027, 0, 12));
  expect(B.hourAtOrAfter(Date.UTC(2027, 0, 12))).toBe(Date.UTC(2027, 0, 12));
});
test("a grant is complimentary and expires without changing the calendar", () => {
  const state = { ...B.empty, grant: { plan: "scale", until: end } as const };
  expect(B.effective(state, Catalog.standard, start).name).toBe("scale");
  expect(B.effective(state, Catalog.standard, end).name).toBe("free");
  expect(DateTime.toEpochMillis(B.period(state, start).start)).toBe(
    Date.UTC(2026, 11, 1),
  );
});
test("threshold jumps skip the lower warning", () => {
  expect(B.threshold(10000, 10000)).toBe(100);
  expect(B.threshold(8000, 10000)).toBe(80);
  expect(B.threshold(7999, 10000)).toBeNull();
});
