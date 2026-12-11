/**
 * The plans as docs/billing.md's table writes them, and a local stack's
 * smaller Free allowance, which changes nothing else.
 */
import { describe, expect, test } from "bun:test";
import * as Plan from "../src/domain/Plan.ts";

const row = (plan: Plan.Plan) => ({
  monthlyCents: plan.monthlyCents,
  allowance: plan.allowance,
  overageCentsPer100k: plan.overageCentsPer100k,
  refusedAtPercent: plan.refusedAtPercent,
  historyDays: plan.historyDays,
  environments: plan.environments,
  members: plan.members,
  maxRetries: plan.maxRetries,
});

describe("Plan", () => {
  test("Free, Pro and Scale are the table of docs/billing.md", () => {
    expect(Plan.all.map((plan) => plan.name)).toEqual(["free", "pro", "scale"]);
    expect(row(Plan.free)).toEqual({
      monthlyCents: 0,
      allowance: 10_000,
      overageCentsPer100k: null,
      refusedAtPercent: 110,
      historyDays: 3,
      environments: 2,
      members: 3,
      maxRetries: 9,
    });
    expect(row(Plan.pro)).toEqual({
      monthlyCents: 2_900,
      allowance: 250_000,
      overageCentsPer100k: 800,
      refusedAtPercent: null,
      historyDays: 30,
      environments: null,
      members: null,
      maxRetries: 20,
    });
    expect(row(Plan.scale)).toEqual({
      monthlyCents: 24_900,
      allowance: 3_000_000,
      overageCentsPer100k: 600,
      refusedAtPercent: null,
      historyDays: 90,
      environments: null,
      members: null,
      maxRetries: 20,
    });
    expect(Plan.freeWorkspacesPerPerson).toBe(2);
  });

  test("a catalog with Free's allowance replaced changes only that", () => {
    const catalog = Plan.Catalog.make({ freeAllowance: 5 });

    expect(row(catalog.free)).toEqual({ ...row(Plan.free), allowance: 5 });
    expect(catalog.free.name).toBe("free");
    expect(catalog.pro).toBe(Plan.pro);
    expect(catalog.scale).toBe(Plan.scale);
    expect(Plan.Catalog.make()).toBe(Plan.Catalog.standard);
    expect(Plan.Catalog.plan(catalog, "free")).toBe(catalog.free);
    expect(Plan.Catalog.plan(Plan.Catalog.standard, "pro")).toBe(Plan.pro);
  });
});
