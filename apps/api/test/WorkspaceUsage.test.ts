/**
 * What a workspace is told it used: the billable deliveries the ledger
 * holds for the period, every environment's, the directory's environments
 * each with its share (none for one the ledger never heard of, and one the
 * directory no longer has left out but still counted), where that stands,
 * and until when it is refused.
 */
import { describe, expect, test } from "bun:test";
import { BillingPeriod } from "@durablehooks/billing/domain/BillingPeriod";
import * as Plan from "@durablehooks/billing/domain/Plan";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import {
  DisplayName,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import { DateTime } from "effect";
import { answer } from "../src/WorkspaceUsage.ts";

const period = BillingPeriod.containing(
  DateTime.makeUnsafe("2026-12-11T15:00:00Z"),
);
const acme = WorkspaceId.make("org_acme");

const production = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1T1");
const staging = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1T2");
const deleted = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1T3");

const inDirectory = (id: EnvironmentId, name: string, slug: string) =>
  new Environment({
    id,
    workspaceId: acme,
    slug: EnvironmentSlug.make(slug),
    name: DisplayName.make(name),
    createdAt: period.start,
    suspendedAt: null,
    machine: null,
    localTo: null,
  });

const inLedger = (id: EnvironmentId, billable: number) =>
  new EnvironmentUsage({
    environmentId: id,
    workspaceId: acme,
    meters: { billable, requests: billable * 2 },
    storageBytes: null,
    storageReadAt: null,
    lastReportAt: null,
    finalReportAt: null,
  });

const environments = [
  inDirectory(production, "production", "abcdefghjkmn"),
  inDirectory(staging, "staging", "pqrstvwxyz01"),
];

describe("WorkspaceUsage", () => {
  test("the total is every environment's in the ledger; the list is the directory's", () => {
    const said = answer({
      plan: Plan.free,
      period,
      environments,
      ledger: [inLedger(production, 6_000), inLedger(deleted, 2_500)],
    });

    expect(said.billing).toBe(true);
    expect(said.used).toBe(8_500);
    expect(said.state).toBe("near");
    expect(said.refusedUntil).toBeNull();
    expect(said.period).toEqual({ start: period.start, end: period.end });
    expect(
      said.environments.map(({ id, name, used }) => ({
        id: String(id),
        name,
        used,
      })),
    ).toEqual([
      { id: String(production), name: "production", used: 6_000 },
      { id: String(staging), name: "staging", used: 0 },
    ]);
    // A slug is an ingest address, and a key of one environment may read
    // this: it is never told another's.
    expect(JSON.stringify(said)).not.toContain("abcdefghjkmn");
    expect(JSON.stringify(said)).not.toContain("pqrstvwxyz01");
    expect(said.plan).toMatchObject({
      name: "free",
      allowance: 10_000,
      historyDays: 3,
      environments: 2,
      members: 3,
      maxRetries: 9,
      price: { monthlyCents: 0, overageCentsPer100k: null },
    });
  });

  test("past 110% on Free it is refused until the period's end; a paid plan never", () => {
    const refused = answer({
      plan: Plan.free,
      period,
      environments,
      ledger: [inLedger(production, 11_000)],
    });
    const paid = answer({
      plan: Plan.pro,
      period,
      environments,
      ledger: [inLedger(production, 400_000)],
    });

    expect(refused.state).toBe("refused");
    expect(refused.refusedUntil).toEqual(period.end);
    expect(paid.state).toBe("reached");
    expect(paid.refusedUntil).toBeNull();
    expect(paid.plan.environments).toBeNull();
  });

  test("nothing counted is ok, with every environment at nought", () => {
    const quiet = answer({ plan: Plan.free, period, environments, ledger: [] });

    expect(quiet.used).toBe(0);
    expect(quiet.state).toBe("ok");
    expect(quiet.environments.map((share) => share.used)).toEqual([0, 0]);
  });
});
