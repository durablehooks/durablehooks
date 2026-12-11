/**
 * The rule of the billable unit (docs/billing.md, "The unit"), as numbers.
 */
import { describe, expect, test } from "bun:test";
import * as Billable from "../src/domain/Billable.ts";

describe("Billable", () => {
  test("a body is one chunk up to 64 KiB, and one more for each 64 KiB past it", () => {
    expect(Billable.chunks(0)).toBe(1);
    expect(Billable.chunks(1)).toBe(1);
    expect(Billable.chunks(65_536)).toBe(1);
    expect(Billable.chunks(65_537)).toBe(2);
    expect(Billable.chunks(5 * 1024 * 1024)).toBe(80);
  });

  test("a webhook counts its deliveries, or once with none, times its chunks", () => {
    expect(Billable.ofWebhook(100, 0)).toBe(1);
    expect(Billable.ofWebhook(100, 3)).toBe(3);
    expect(Billable.ofWebhook(65_537, 0)).toBe(2);
    expect(Billable.ofWebhook(65_537, 3)).toBe(6);
  });

  test("deliveries a replay creates count their webhook's chunks each", () => {
    expect(Billable.ofCreated(100, 2)).toBe(2);
    expect(Billable.ofCreated(65_537, 2)).toBe(4);
    expect(Billable.ofCreated(65_537, 0)).toBe(0);
  });
});
