/** Check the actual distribution, including mixed packages and entry points. */
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportSources } from "../selfhost.ts";

test("the Apache distribution replaces hosted wiring and excludes the control plane", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dh-export-"));
  const root = join(dir, "core");
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  try {
    await exportSources(root);
    for (const path of [
      "apps/admin",
      "apps/web/src/admin",
      "packages/api/src/AdminApi.ts",
      "apps/billing",
      "adapters/polar",
      "apps/api/src/PlanLimits.ts",
      "apps/meter/src/Terms.ts",
      "contexts/billing/src/application/Collection.ts",
    ])
      expect(existsSync(join(root, path))).toBe(false);
    for (const path of [
      "apps/cli/src/main.ts",
      "skills/durablehooks/SKILL.md",
      "apps/web/src/app/main.ts",
      "apps/api/src/ApiWorker.ts",
      "LICENSE",
      "NOTICE",
    ])
      expect(existsSync(join(root, path))).toBe(true);
    for (const dir of ["apps/api", "apps/meter"])
      expect(read(dir + "/src/Edition.ts")).toBe(
        readFileSync(dir + "/src/SelfHosted.ts", "utf8"),
      );
    expect(read("alchemy.run.ts")).toBe(
      readFileSync("selfhost.run.ts", "utf8"),
    );
    expect(JSON.parse(read("apps/api/package.json")).license).toBe(
      "Apache-2.0",
    );
    expect(read("apps/api/package.json")).not.toContain("@durablehooks/polar");
    await expect(exportSources(root)).rejects.toThrow("EEXIST");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
