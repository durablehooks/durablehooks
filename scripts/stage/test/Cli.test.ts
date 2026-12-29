import { describe, expect, test } from "bun:test";
import { Duration, Effect, Fiber, Layer, Result } from "effect";
import { Command } from "effect/cli";
import { TestClock, TestConsole } from "effect/testing";
import { stage } from "../Cli.ts";
import {
  cliEnvironment,
  type FakeNpmOptions,
  fakeNpm,
  fakeTerminal,
  type Keystroke,
  stagedVersion,
} from "./TestEnvironment.ts";

/**
 * Runs `bun stage` against a fake npm, typing `keystrokes`, with a clock that
 * runs as far as the session needs.
 */
const runStage = (
  npmOptions: FakeNpmOptions,
  keystrokes: ReadonlyArray<Keystroke>,
) => {
  const npm = fakeNpm(npmOptions);
  const terminal = fakeTerminal(keystrokes);
  return Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      Effect.result(Command.runWith(stage, { version: "test" })([])),
    );
    // Let time pass a second at a time, so every sleep and timeout the
    // session starts along the way also comes due.
    for (let second = 0; fiber.pollUnsafe() === undefined; second++) {
      if (second > 3600) throw new Error("bun stage did not finish");
      yield* TestClock.adjust(Duration.seconds(1));
    }
    const result = yield* Fiber.join(fiber);
    const output = (yield* TestConsole.logLines).join("\n");
    return { result, output, calls: npm.calls, frames: terminal.frames };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(npm.layer, terminal.layer, cliEnvironment).pipe(
        Layer.provideMerge(TestClock.layer()),
      ),
    ),
    Effect.runPromise,
  );
};

const lastFrame = (frames: ReadonlyArray<string>) => frames.at(-1) ?? "";

describe("bun stage", () => {
  test("lists the staged versions, newest first", async () => {
    const run = await runStage(
      {
        staged: [stagedVersion("0.1.0"), stagedVersion("0.2.0", "validating")],
        reviewLists: 1,
      },
      ["q"],
    );

    expect(Result.isSuccess(run.result)).toBe(true);
    expect(lastFrame(run.frames)).toContain(
      "› 0.2.0  ◌ npm is reviewing    latest · staged 2026-11-26 14:41 UTC by GitHub Actions\n  0.1.0  ● ready to publish",
    );
  });

  test("publishes after enter, then enter again on the confirmation", async () => {
    const run = await runStage({ staged: [stagedVersion("0.1.0")] }, [
      "return",
      "return",
      "q",
    ]);

    expect(Result.isSuccess(run.result)).toBe(true);
    expect(run.calls).toEqual([
      "npm stage list durablehooks",
      "npm stage approve id-0.1.0",
      "npm stage list durablehooks",
    ]);
    expect(run.frames.join("\n")).toContain("Publish durablehooks@0.1.0?");
    expect(lastFrame(run.frames)).toContain("Published durablehooks@0.1.0.");
    expect(lastFrame(run.frames)).toContain("Nothing is staged.");
    expect(run.output).toContain(
      "Published durablehooks@0.1.0: https://www.npmjs.com/package/durablehooks/v/0.1.0",
    );
  });

  test("an approved release asks for latest to follow, once", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.0.9", "staged", "next")], publishLists: 2 },
      ["return", "return", Duration.minutes(1), "q"],
    );

    expect(run.frames.join("\n")).toContain("points latest at it");
    expect(run.calls.slice(0, 3)).toEqual([
      "npm stage list durablehooks",
      "npm stage approve id-0.0.9",
      "promote 0.0.9",
    ]);
    expect(run.calls.filter((call) => call.startsWith("promote"))).toHaveLength(
      1,
    );
    expect(run.output).toContain(
      "Asked Release dh to point latest at durablehooks@0.0.9",
    );
  });

  test("says how to ask again when asking for latest failed", async () => {
    const run = await runStage(
      {
        staged: [stagedVersion("0.0.9", "staged", "next")],
        promotionFails: "gh: not signed in",
      },
      ["return", "return", "q"],
    );

    expect(run.output).toContain("Published durablehooks@0.0.9");
    expect(run.output).toContain("gh: not signed in");
    expect(run.output).toContain("run gh workflow run");
  });

  test("a failed approval does not ask for latest", async () => {
    const run = await runStage(
      {
        staged: [stagedVersion("0.0.9", "staged", "next")],
        approveFails: "409 Conflict",
      },
      ["return", "return", "q"],
    );

    expect(run.calls).not.toContain("promote 0.0.9");
  });

  test("publishes the version the cursor is on", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.1.0"), stagedVersion("0.2.0")] },
      ["down", "return", "return", "q"],
    );

    expect(run.calls).toContain("npm stage approve id-0.1.0");
    expect(run.calls).not.toContain("npm stage approve id-0.2.0");
  });

  test("a version older than the published one cannot be published", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.0.7")], latest: "0.0.8" },
      ["return", "return", "q"],
    );

    expect(run.calls).toEqual(["npm stage list durablehooks"]);
    expect(run.frames.join("\n")).toContain("0.0.7  ○ older than latest");
    expect(run.frames.join("\n")).toContain(
      "publishing it would move latest back. Reject it with npm stage reject id-0.0.7.",
    );
  });

  test("a newer version published elsewhere while the list was open stops the older one", async () => {
    const run = await runStage(
      {
        staged: [stagedVersion("0.0.7")],
        latest: "0.0.6",
        latestLater: "0.0.8",
      },
      ["return", "return", "q"],
    );

    expect(run.calls).not.toContain("npm stage approve id-0.0.7");
    expect(lastFrame(run.frames)).toContain(
      "publishing it would move latest back",
    );
  });

  test("once the newest is approved, the older ones cannot be, though npm still gives the old tag", async () => {
    const run = await runStage(
      {
        staged: ["0.0.5", "0.0.7", "0.0.8"].map((v) => stagedVersion(v)),
        latest: "0.0.6",
      },
      ["return", "return", "return", "return", "down", "return", "return", "q"],
    );

    expect(run.calls.filter((call) => call.includes("approve"))).toEqual([
      "npm stage approve id-0.0.8",
    ]);
  });

  test("escape on the confirmation goes back without publishing", async () => {
    const run = await runStage({ staged: [stagedVersion("0.1.0")] }, [
      "return",
      "escape",
      "q",
    ]);

    expect(run.calls).toEqual(["npm stage list durablehooks"]);
    expect(lastFrame(run.frames)).toContain("› 0.1.0");
  });

  test("a version npm still reviews cannot be published yet", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.1.0", "validating")], reviewLists: 10 },
      ["return", "q"],
    );

    expect(run.calls).not.toContain("npm stage approve id-0.1.0");
    expect(run.frames.join("\n")).toContain(
      "npm is still reviewing durablehooks@0.1.0",
    );
  });

  test("r refreshes the list", async () => {
    const run = await runStage({ staged: [stagedVersion("0.1.0")] }, [
      "r",
      "q",
    ]);

    expect(run.calls).toEqual([
      "npm stage list durablehooks",
      "npm stage list durablehooks",
    ]);
  });

  test("shows a version as publishing until npm has published it", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.1.0")], publishLists: 2 },
      ["return", "return", Duration.minutes(1), "q"],
    );

    expect(run.calls).toEqual([
      "npm stage list durablehooks",
      "npm stage approve id-0.1.0",
      "npm stage list durablehooks",
      "npm stage list durablehooks",
      "npm stage list durablehooks",
    ]);
    const frames = run.frames.join("\n");
    expect(frames).toContain("npm is publishing durablehooks@0.1.0...");
    expect(frames).toContain("› 0.1.0  ◌ publishing");
    expect(lastFrame(run.frames)).toContain("Published durablehooks@0.1.0.");
    expect(run.output).toContain(
      "Published durablehooks@0.1.0: https://www.npmjs.com/package/durablehooks/v/0.1.0",
    );
  });

  test("a version npm is publishing cannot be approved again", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.1.0")], publishLists: 100 },
      ["return", "return", "return", "return", "q"],
    );

    expect(
      run.calls.filter((call) => call.startsWith("npm stage approve")),
    ).toEqual(["npm stage approve id-0.1.0"]);
    expect(run.frames.join("\n")).toContain(
      "npm is publishing durablehooks@0.1.0.",
    );
  });

  test("quitting before npm has published says so", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.1.0")], publishLists: 100 },
      ["return", "return", "q"],
    );

    expect(run.output).toContain("npm is still publishing durablehooks@0.1.0.");
    expect(run.output).not.toContain("Published");
  });

  test("a version in another state on npm cannot be published", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.1.0", "rejected")] },
      ["return", "q"],
    );

    expect(run.calls).not.toContain("npm stage approve id-0.1.0");
    expect(run.frames.join("\n")).toContain(
      "durablehooks@0.1.0 is rejected on npm",
    );
  });

  test("checks on a review by itself until the version is ready", async () => {
    const run = await runStage(
      { staged: [stagedVersion("0.1.0", "validating")], reviewLists: 2 },
      [Duration.minutes(1), "return", "return", "q"],
    );

    expect(run.calls).toEqual([
      "npm stage list durablehooks",
      "npm stage list durablehooks",
      "npm stage list durablehooks",
      "npm stage approve id-0.1.0",
      "npm stage list durablehooks",
    ]);
  });

  test("shows why npm failed to publish, and keeps the version", async () => {
    const run = await runStage(
      {
        staged: [stagedVersion("0.1.0")],
        approveFails: "409 Conflict",
      },
      ["return", "return", "q"],
    );

    expect(Result.isSuccess(run.result)).toBe(true);
    expect(lastFrame(run.frames)).toContain(
      "npm stage approve id-0.1.0 failed: 409 Conflict",
    );
    expect(lastFrame(run.frames)).toContain("› 0.1.0");
    expect(run.output).not.toContain("Published");
  });

  test("shows why npm failed to list", async () => {
    const run = await runStage({ staged: [], listFails: "E401 Unauthorized" }, [
      "q",
    ]);

    expect(Result.isSuccess(run.result)).toBe(true);
    expect(lastFrame(run.frames)).toContain("E401 Unauthorized");
  });

  test("ctrl-c quits", async () => {
    const run = await runStage({ staged: [stagedVersion("0.1.0")] }, []);

    expect(Result.isSuccess(run.result)).toBe(true);
    expect(run.calls).toEqual(["npm stage list durablehooks"]);
  });
});
