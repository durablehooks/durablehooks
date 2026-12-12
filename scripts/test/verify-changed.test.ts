/** What checks a contributor gets for a diff, without starting a stack. */
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, plan, routes } from "../verify-changed.ts";

test("guidance and pure domain changes need the fast suite alone", () => {
  expect(
    plan([
      "apps/web/AGENTS.md",
      "contexts/delivery/src/Requests.ts",
      "bootstrap/bootstrap.run.ts",
    ]).commands,
  ).toEqual([["run", "verify:fast"]]);
});

test("direct tests and inferred targets run once, one file at a time", () => {
  const { commands, notes } = plan([
    "apps/ingest/src/Ingest.ts",
    "test/integration/receive.test.ts",
    "apps/web/src/admin/Page.ts",
    "e2e/journeys/hosted/control-plane.e2e.ts",
  ]);
  expect(commands).toEqual([
    ["run", "verify:fast"],
    ["run", "test:integration", "test/integration/receive.test.ts"],
    ["run", "test:e2e", "e2e/journeys/local/receive.test.ts"],
    ["run", "test:e2e", "e2e/journeys/hosted/control-plane.e2e.ts"],
  ]);
  expect(notes.join(" ")).toContain("operator");
});

test("a browser journey and its screen select one file on the browser runner", () => {
  const file = "e2e/journeys/local/docs.e2e.ts";
  expect(plan([file]).commands).toEqual([
    ["run", "verify:fast"],
    ["run", "test:e2e", file],
  ]);
  expect(plan(["apps/web/content/docs/cli.md", file]).commands).toEqual(
    plan([file]).commands,
  );
});

test("changes to shared infrastructure exercise lanes, D1 and the harness", () => {
  const { commands } = plan([
    "patches/example.patch",
    "test/support/BundleCache.ts",
    "e2e/support/World.ts",
  ]);
  expect(commands).toContainEqual([
    "run",
    "test:integration",
    "--lane=open",
    "--lane=mail",
  ]);
  expect(commands).toContainEqual([
    "run",
    "test:integration",
    "test/integration/local-d1.test.ts",
  ]);
  expect(commands).toContainEqual(["run", "test:harness"]);
  expect(commands).toContainEqual([
    "run",
    "test:e2e",
    "e2e/journeys/local/receive.test.ts",
  ]);
});

test("specific paths select the corresponding boundary and journey", () => {
  const { commands } = plan([
    "apps/environment/src/WatcherSockets.ts",
    "apps/cli/src/commands/Secrets.ts",
  ]);
  expect(commands).toContainEqual([
    "run",
    "test:integration",
    "test/integration/relay.test.ts",
  ]);
  expect(commands).toContainEqual([
    "run",
    "test:e2e",
    "e2e/journeys/local/verification.test.ts",
  ]);
  expect(commands).toHaveLength(3);
});

test("every suggested file exists and removed tests require review", () => {
  for (const route of routes) {
    if (route.integration)
      expect(
        existsSync(`test/integration/${route.integration}.test.ts`),
        route.integration,
      ).toBe(true);
    if (route.journey)
      expect(existsSync(`e2e/journeys/${route.journey}`), route.journey).toBe(
        true,
      );
  }
  const removed = plan(["test/integration/removed.test.ts"]);
  expect(removed.commands).toHaveLength(1);
  expect(removed.notes.join(" ")).toContain("removed.test.ts");
});

test("includes branch changes, staged and unstaged edits, deletions and untracked files", () => {
  const cwd = mkdtempSync(join(tmpdir(), "dh-diff-"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  };
  const put = (file: string) => writeFileSync(join(cwd, file), "new");
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "test");
    put("old");
    put("edit");
    git("add", ".");
    git("commit", "-qm", "base", "--no-gpg-sign");
    put("committed");
    git("add", ".");
    git("commit", "-qm", "topic", "--no-gpg-sign");
    git("mv", "old", "new name");
    writeFileSync(join(cwd, "edit"), "changed");
    put("untracked");
    expect(changedFiles("HEAD~1", cwd).sort()).toEqual([
      "committed",
      "edit",
      "new name",
      "old",
      "untracked",
    ]);
    expect(() => changedFiles("missing", cwd)).toThrow();
    const preview = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "../verify-changed.ts"),
        "--dry-run",
        "--base",
        "HEAD~1",
      ],
      { cwd },
    );
    expect(preview.exitCode, preview.stderr.toString()).toBe(0);
    expect(preview.stdout.toString()).toContain('Changed "committed"');
    expect(preview.stdout.toString()).toContain("bun run verify:fast");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
