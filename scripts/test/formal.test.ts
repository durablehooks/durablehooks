/**
 * How `bun run formal` reads its models and TLC's answers: a configuration
 * checks the module before its first dot, and only a run TLC finished with
 * no error passes; and a kept jar is run only while it is the pinned one.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKept, moduleOf, verdictOf } from "../formal.ts";

const passed = `Progress(16) at 2026-12-10: 2,478,155 states generated, 437,167 distinct states found
Model checking completed. No error has been found.
  Estimates of the probability that TLC did not check all reachable states
6132911 states generated, 702429 distinct states found, 0 states left on queue.`;

describe("bun run formal", () => {
  test("a configuration checks the module named before its first dot", () => {
    expect(moduleOf("formal/handout/MCHandout.race.cfg")).toBe(
      "formal/handout/MCHandout.tla",
    );
    expect(moduleOf("formal/alarm/Alarm.cfg")).toBe("formal/alarm/Alarm.tla");
  });

  test("a finished run with no error passes, and says how many states", () => {
    expect(verdictOf(0, passed)).toEqual({
      kind: "passed",
      summary: "702,429 distinct states",
    });
  });

  test("a violation fails, naming it", () => {
    const output = `Error: Invariant NeverTwoSenders is violated.
Error: The behavior up to this point is:`;
    expect(verdictOf(12, output)).toEqual({
      kind: "failed",
      reason: "Invariant NeverTwoSenders is violated.",
    });
  });

  test("a run that did not say it finished never passes", () => {
    expect(verdictOf(0, "Progress(16): 2,478,155 states generated")).toEqual({
      kind: "failed",
      reason: "TLC exited 0",
    });
  });

  test("a kept jar that is missing, damaged or replaced is not the pinned one", async () => {
    const folder = await mkdtemp(join(tmpdir(), "durablehooks-formal-"));
    try {
      const path = join(folder, "tla2tools.jar");
      expect(await isKept(path)).toBe(false);
      await Bun.write(path, "not the jar that was pinned");
      expect(await isKept(path)).toBe(false);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
