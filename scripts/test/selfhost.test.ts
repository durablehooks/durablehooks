/** Check the actual distribution, including mixed packages and entry points. */
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { exportSources } from "../selfhost.ts";

const manifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      workspaces: Schema.Struct({ packages: Schema.Array(Schema.String) }),
    }),
  ),
);
const project = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      references: Schema.Array(Schema.Struct({ path: Schema.String })),
    }),
  ),
);

test("the Apache distribution replaces hosted wiring and excludes the control plane", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dh-export-"));
  const root = join(dir, "core");
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  try {
    await exportSources(root);
    // A missing workspace breaks install even when nothing imports it.
    const { workspaces } = manifest(read("package.json"));
    for (const workspace of workspaces.packages) {
      const manifests = new Bun.Glob(workspace + "/package.json");
      expect([...manifests.scanSync(root)], workspace).not.toHaveLength(0);
    }
    const { references } = project(read("tsconfig.json"));
    for (const { path } of references)
      expect(existsSync(join(root, path)), path).toBe(true);
    for (const path of [
      "dogfood",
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
      "skills/test-webhooks/SKILL.md",
      "skills/test-webhooks/references/providers.md",
      "skills/test-webhooks/agents/openai.yaml",
      "skills/test-webhooks/scripts/github-pr.jsonl",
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
