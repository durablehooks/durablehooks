import { describe, expect, test } from "bun:test";
import { Effect, Layer, Result, Schema, SemVer } from "effect";
import { Promotion } from "../Promotion.ts";
import { fakeSpawner, type Reply } from "./FakeSpawner.ts";

const request = async (reply: Reply) => {
  const { layer, spawned } = fakeSpawner(reply);
  const result = await Promotion.use((promotion) =>
    promotion.request(SemVer.parseUnsafe("0.0.9")),
  ).pipe(
    Effect.result,
    Effect.provide(Promotion.layer.pipe(Layer.provide(layer))),
    Effect.runPromise,
  );
  return { result, commands: spawned.map(({ command }) => command) };
};

const Workflow = Schema.Struct({
  on: Schema.Struct({
    workflow_dispatch: Schema.Struct({
      inputs: Schema.Record(Schema.String, Schema.Unknown),
    }),
  }),
});

describe("asking Release dh to promote", () => {
  test("runs the workflow with an input it has", async () => {
    const { result, commands } = await request({});
    expect(Result.isSuccess(result)).toBe(true);
    expect(commands).toEqual([
      "gh workflow run release-dh.yml --ref main -f promote=0.0.9",
    ]);
    const { on } = Schema.decodeUnknownSync(Workflow)(
      Bun.YAML.parse(await Bun.file(".github/workflows/release-dh.yml").text()),
    );
    expect(Object.keys(on.workflow_dispatch.inputs)).toContain("promote");
  });

  test("says what gh said when it fails", async () => {
    const { result } = await request({ stderr: "not logged in", exitCode: 4 });
    expect(Result.isFailure(result) && result.failure.reason).toBe(
      "not logged in",
    );
  });
});
