import { describe, expect, test } from "bun:test";
import { Effect, Layer, Result } from "effect";
import { NpmStage } from "../NpmStage.ts";
import { PackageName, StageId } from "../StagedVersion.ts";
import { latestIs, npmJson } from "./TestEnvironment.ts";
import { fakeSpawner, type Reply } from "./FakeSpawner.ts";

const packageName = PackageName.make("durablehooks");
const stageId = StageId.make("0b1537e6-a624-40d9-85f5-bbfa4771cdf5");

/**
 * Runs `use` against `NpmStage.layer` over a spawner that answers every
 * command with `reply`, and returns what it spawned.
 */
const withNpm = <A, E>(
  reply: Reply,
  use: (npm: NpmStage["Service"]) => Effect.Effect<A, E>,
) => {
  const { layer, spawned } = fakeSpawner(reply);
  return NpmStage.use(use).pipe(
    Effect.result,
    Effect.provide(NpmStage.layer.pipe(Layer.provide(layer))),
    Effect.map((result) => ({ result, spawned })),
    Effect.runPromise,
  );
};

describe("NpmStage", () => {
  test("list decodes what npm stage list --json prints", async () => {
    const { result, spawned } = await withNpm(
      { stdout: JSON.stringify([npmJson("0.0.1", "validating")]) },
      (npm) => npm.list(packageName),
    );

    expect(spawned.map((s) => s.command)).toEqual([
      "npm stage list durablehooks --json",
    ]);
    const [version] = Result.getOrThrow(result);
    expect(version?.spec).toBe("durablehooks@0.0.1");
    expect(version?.inReview).toBe(true);
  });

  test("list puts the newest version first", async () => {
    const { result } = await withNpm(
      {
        stdout: JSON.stringify([
          npmJson("0.2.0"),
          npmJson("0.10.0"),
          npmJson("0.9.1"),
        ]),
      },
      (npm) => npm.list(packageName),
    );

    expect(Result.getOrThrow(result).map((s) => s.spec)).toEqual([
      "durablehooks@0.10.0",
      "durablehooks@0.9.1",
      "durablehooks@0.2.0",
    ]);
  });

  test("tags asks npm afresh what each dist-tag points at", async () => {
    const { result, spawned } = await withNpm(
      { stdout: JSON.stringify({ latest: "0.0.8" }) },
      (npm) => npm.tags(packageName),
    );

    expect(spawned.map((s) => s.command)).toEqual([
      "npm view durablehooks dist-tags --json --prefer-online",
    ]);
    expect(Result.getOrThrow(result)).toEqual(latestIs("0.0.8"));
  });

  test("a failure carries the summary npm prints as JSON", async () => {
    const { result } = await withNpm(
      {
        exitCode: 1,
        stdout: JSON.stringify({
          error: {
            code: "E404",
            summary: 'staged version "x" not found',
            detail: "",
          },
        }),
      },
      (npm) => npm.list(packageName),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.reason).toBe('staged version "x" not found');
    }
  });

  test("a failure without JSON falls back to stderr", async () => {
    const { result } = await withNpm(
      { exitCode: 1, stderr: "npm error code E401\n" },
      (npm) => npm.list(packageName),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.reason).toBe("npm error code E401");
    }
  });

  test("output that is not a list of staged versions fails", async () => {
    const { result } = await withNpm({ stdout: "[{}]" }, (npm) =>
      npm.list(packageName),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.reason).toStartWith("unexpected output");
    }
  });

  test("approve runs on the terminal, for two-factor authentication", async () => {
    const { result, spawned } = await withNpm({}, (npm) =>
      npm.approve(stageId),
    );

    expect(Result.isSuccess(result)).toBe(true);
    expect(spawned).toEqual([
      {
        command: `npm stage approve ${stageId}`,
        options: { stdin: "inherit", stdout: "inherit", stderr: "inherit" },
      },
    ]);
  });

  test("approve fails when npm does", async () => {
    const { result } = await withNpm({ exitCode: 1 }, (npm) =>
      npm.approve(stageId),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.reason).toBe("npm exited with code 1");
    }
  });
});
