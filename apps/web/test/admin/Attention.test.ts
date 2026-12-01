/**
 * What the control plane's Overview says needs an operator: pure functions
 * of the canary's report and the usage overview.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import * as Attention from "../../src/admin/domain/Attention.ts";
import { allRight, report } from "./canary.ts";
import { now, usageOverview, workspaceUsage } from "./fixtures.ts";

const keys = (items: ReadonlyArray<Attention.Item>) =>
  items.map((item) => item.key);

describe("Attention.fromCanary", () => {
  test("no canary is nothing to say", () => {
    expect(Attention.fromCanary(now, null)).toEqual([]);
  });

  test("a canary that checked a minute ago with every scenario right is nothing", () => {
    expect(Attention.fromCanary(now, allRight())).toEqual([]);
  });

  test("one that has not checked in five minutes may have stopped; one with events wrong is wrong", () => {
    const quiet = report({
      lastCheckedAt: DateTime.add(now, { minutes: -6 }),
    });
    expect(keys(Attention.fromCanary(now, quiet))).toEqual([
      "canary-stopped",
      "canary-wrong",
    ]);
    expect(Attention.fromCanary(now, quiet)[1]?.title).toBe(
      "1 of 2 scenarios wrong",
    );
    // Never checked at all is quiet too.
    expect(
      keys(
        Attention.fromCanary(
          now,
          report({ lastCheckedAt: null, scenarios: allRight().scenarios }),
        ),
      ),
    ).toEqual(["canary-stopped"]);
  });

  test("one that cannot be read is a warning, which says nothing of the service", () => {
    const [item] = Attention.fromCanary(now, "unreadable");
    expect(item?.tone).toBe("warning");
    expect(item?.title).toBe("The canary could not be read");
  });
});

describe("Attention.fromUsage", () => {
  const failingOf = (meters: Record<string, number>) =>
    Attention.fromUsage(
      usageOverview({ failing: [workspaceUsage({ meters })] }),
      "24h",
    ).first;

  test.each<[string, Record<string, number>, number]>([
    ["5% and ten failed", { delivered: 190, failed: 10 }, 1],
    ["ten failed, under 5%", { delivered: 900, failed: 10 }, 0],
    ["a high share of a few", { delivered: 1, failed: 9 }, 0],
    ["nothing settled", {}, 0],
  ])("a failing workspace: %s", (_, meters, count) => {
    expect(failingOf(meters)).toHaveLength(count);
  });

  test("its words and link", () => {
    const [item] = failingOf({ delivered: 190, failed: 10 });
    expect(item?.title).toBe("Acme: 5.0% of deliveries failed");
    expect(item?.text).toBe("10 of 200 failed in the last 24 hours.");
    expect(item?.link?.label).toBe("Open the workspace");
  });

  test("reports not recorded and environments suspended come after", () => {
    const { then } = Attention.fromUsage(usageOverview(), "24h");
    // The fixture has one suspended environment and no dead letters.
    expect(keys(then)).toEqual(["suspended"]);
    expect(then[0]?.title).toBe("1 environment is suspended");
  });
});

describe("Attention.ordered", () => {
  test("the canary's first, then failing workspaces, an unreadable canary, then the rest", () => {
    const usage = Attention.fromUsage(usageOverview(), "24h");
    expect(
      keys(Attention.ordered(Attention.fromCanary(now, "unreadable"), usage)),
    ).toEqual(["failing:wsp_globex", "canary-unreadable", "suspended"]);
  });
});
