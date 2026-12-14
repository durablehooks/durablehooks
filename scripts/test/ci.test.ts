import { expect, test } from "bun:test";
import { names } from "../../test/integration/Lanes.ts";
import { shard } from "../ci-integration.ts";

test("CI runs every lane once, with hosted, billing, mail and notices on an uncontended runner", () => {
  const quiet = shard("serial");
  const other = shard("parallel");
  expect(quiet.concurrency).toBe(1);
  expect(quiet.lanes).toContain("hosted");
  expect(quiet.lanes).toContain("billing");
  expect(quiet.lanes).toContain("mail");
  expect(quiet.lanes).toContain("notices");
  expect([...quiet.lanes, ...other.lanes].sort()).toEqual([...names].sort());
  expect(() => shard("typo")).toThrow();
});

const scope = (...paths: string[]) => {
  const result = Bun.spawnSync(["bash", ".github/scripts/ci-scope.sh"], {
    stdin: Buffer.from(paths.map((path) => path + "\0").join("")),
  });
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().trim();
};

test("only a nonempty diff confined to internal Markdown can skip stacks", () => {
  expect(scope("docs/definition.md", "AGENTS.md")).toBe("stacks=false");
  expect(scope()).toBe("stacks=true");
  for (const path of [
    "apps/web/content/docs/start.md",
    ".github/workflows/ci.yml",
    "docs/example.ts",
    "apps/admin/src/AdminWorker.ts",
    "bun.lock",
    "other\nAGENTS.md",
  ]) {
    expect(scope("docs/definition.md", path)).toBe("stacks=true");
  }
});

test("the required gate fails closed even without shell errexit", async () => {
  const workflow = Bun.YAML.parse(
    await Bun.file(".github/workflows/ci.yml").text(),
  ) as {
    jobs: { ci: { steps: Array<{ run: string }> } };
  };
  const gate = workflow.jobs.ci.steps[0]!.run;
  const passes = (override: Record<string, string>) =>
    Bun.spawnSync(["bash", "-c", gate], {
      env: {
        GITHUB_EVENT_NAME: "pull_request",
        PLAN: "true",
        SCOPE: "success",
        CHECKS: "success",
        STACKS: "success success success",
        ...override,
      },
    }).exitCode === 0;
  expect(passes({})).toBe(true);
  const docs = { PLAN: "false", STACKS: "skipped success skipped" };
  expect(passes({ ...docs, STACKS: "skipped skipped skipped" })).toBe(false);
  expect(passes({ ...docs, STACKS: "skipped failure skipped" })).toBe(false);
  expect(passes(docs)).toBe(true);
  expect(passes({ ...docs, GITHUB_EVENT_NAME: "merge_group" })).toBe(false);
  expect(passes({ CHECKS: "failure" })).toBe(false);
  expect(passes({ ...docs, SCOPE: "cancelled" })).toBe(false);
  expect(passes({ PLAN: "" })).toBe(false);
  for (const result of ["skipped", "cancelled", "failure"]) {
    expect(passes({ STACKS: `success ${result} success` })).toBe(false);
  }
});
