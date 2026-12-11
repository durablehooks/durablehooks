/**
 * `bun run ci` is CI's jobs on one machine, so a job added to `ci.yml`
 * without its counterpart here would pass locally and never run; and its
 * order is CI's: the end-to-end and harness jobs wait for Checks, and are
 * skipped when it fails.
 */
import { describe, expect, test } from "bun:test";
import { chosen, type Job, jobs, next, type State } from "../ci.ts";

const workflow = Bun.YAML.parse(
  await Bun.file(`${import.meta.dir}/../../.github/workflows/ci.yml`).text(),
) as { jobs: Record<string, { needs?: string | ReadonlyArray<string> }> };

/** `ci.yml`'s jobs, but the one that only says whether the others passed. */
const workflowJobs = Object.keys(workflow.jobs).filter((id) => id !== "ci");

const states = (entries: Record<string, State>) =>
  new Map(Object.entries(entries));

const ids = (list: ReadonlyArray<Job>) => list.map((job) => job.id);

describe("bun run ci", () => {
  test("has a job for every job of ci.yml, and none it does not", () => {
    expect([...new Set(jobs.map((job) => job.mirrors))].sort()).toEqual(
      [...workflowJobs].sort(),
    );
  });

  test("a job waits for what its ci.yml job needs", () => {
    for (const job of jobs) {
      const needs = workflow.jobs[job.mirrors]!.needs ?? [];
      expect([...job.needs].sort()).toEqual(
        [...(typeof needs === "string" ? [needs] : needs)].sort(),
      );
    }
  });

  test("starts what needs nothing, up to the slots", () => {
    const all = states(
      Object.fromEntries(jobs.map((job) => [job.id, "waiting"])),
    );
    expect(ids(next(jobs, all, { jobs: 3, stacks: 1 }).start)).toEqual([
      "checks",
      "integration",
    ]);
    expect(ids(next(jobs, all, { jobs: 1, stacks: 1 }).start)).toEqual([
      "checks",
    ]);
  });

  test("starts the end-to-end jobs once Checks has passed, in the slots left", () => {
    const now = states({
      checks: "passed",
      integration: "running",
      "e2e-local": "waiting",
      "e2e-hosted": "waiting",
      harness: "waiting",
    });
    expect(ids(next(jobs, now, { jobs: 3, stacks: 3 }).start)).toEqual([
      "e2e-local",
      "e2e-hosted",
    ]);
  });

  test("starts no more jobs that start stacks than their slots", () => {
    const now = states({
      checks: "passed",
      integration: "running",
      "e2e-local": "waiting",
      "e2e-hosted": "waiting",
      harness: "waiting",
    });
    expect(ids(next(jobs, now, { jobs: 3, stacks: 1 }).start)).toEqual([]);
    expect(ids(next(jobs, now, { jobs: 3, stacks: 2 }).start)).toEqual([
      "e2e-local",
    ]);
    const after = new Map(now).set("integration", "passed");
    expect(ids(next(jobs, after, { jobs: 3, stacks: 1 }).start)).toEqual([
      "e2e-local",
    ]);
  });

  test("skips what needs a job that failed, and starts none of it", () => {
    const now = states({
      checks: "failed",
      integration: "running",
      "e2e-local": "waiting",
      "e2e-hosted": "waiting",
      harness: "waiting",
    });
    const { start, skip } = next(jobs, now, { jobs: 3, stacks: 1 });
    expect(ids(start)).toEqual([]);
    expect(ids(skip)).toEqual(["e2e-local", "e2e-hosted", "harness"]);
  });

  test("runs only the jobs named, taking what they need as passed", () => {
    const picked = chosen(["e2e-local"]);
    expect(ids(picked)).toEqual(["e2e-local"]);
    expect(picked[0]!.needs).toEqual([]);
    expect(() => chosen(["e2e"])).toThrow("no job e2e");
  });
});
