import { afterAll, beforeAll, describe, expect } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, FileSystem, Option, Path } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import * as UpdateCheck from "../src/UpdateCheck.ts";
import type * as UpdateRules from "../src/UpdateRules.ts";

/** A stand-in for npm's registry: what it says `latest` is, and who asked. */
let latest: string | null = "0.0.2";
let asked: Array<string> = [];
let registry: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  registry = Bun.serve({
    port: 0,
    fetch: (request) => {
      asked.push(new URL(request.url).pathname);
      return latest === null
        ? Response.json({ error: "Not found" }, { status: 404 })
        : Response.json({ name: "durablehooks", version: latest });
    },
  });
});

afterAll(() => registry.stop(true));

const release: UpdateRules.Circumstances = {
  released: "0.0.1",
  ci: undefined,
  optedOut: undefined,
  stderrIsTerminal: true,
};

/** Runs with its own config directory, asking the stand-in. */
const withStandIn = <A, E>(
  body: (
    directory: string,
  ) => Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
  >,
  registryUrl = `http://127.0.0.1:${registry.port}/`,
) =>
  Effect.gen(function* () {
    asked = [];
    latest = "0.0.2";
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    return yield* body(directory).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          DURABLEHOOKS_CONFIG_DIR: directory,
          npm_config_registry: registryUrl,
        }),
      ),
    );
  }).pipe(Effect.provide([BunServices.layer, FetchHttpClient.layer]));

/** What a command would say, after the asking it was given has run. */
const command = (circumstances: UpdateRules.Circumstances = release) =>
  Effect.gen(function* () {
    const prepared = yield* UpdateCheck.prepare(circumstances);
    if (Option.isSome(prepared.asking)) {
      yield* prepared.asking.value;
    }
    return Option.getOrUndefined(prepared.line);
  });

const said =
  "dh 0.0.2 is out (this is 0.0.1). Update: npm install -g durablehooks";

describe("UpdateCheck", () => {
  it.effect(
    "asks once a day, and says a newer version on the next command, once a day",
    () =>
      withStandIn(() =>
        Effect.gen(function* () {
          // The first command asks, and says nothing: it is not held up.
          expect(yield* command()).toBeUndefined();
          expect(asked).toEqual(["/durablehooks/latest"]);

          // The next says what npm said, and does not ask again that day.
          expect(yield* command()).toBe(said);
          expect(yield* command()).toBeUndefined();
          expect(asked).toHaveLength(1);

          // A day on, it asks again, and says it again.
          yield* TestClock.adjust("1 day");
          expect(yield* command()).toBe(said);
          expect(asked).toHaveLength(2);
        }),
      ),
  );

  it.effect("says nothing while npm has nothing (404), and asks a day on", () =>
    withStandIn(() =>
      Effect.gen(function* () {
        latest = null;
        expect(yield* command()).toBeUndefined();
        expect(yield* command()).toBeUndefined();
        expect(asked).toHaveLength(1);
        yield* TestClock.adjust("1 day");
        expect(yield* command()).toBeUndefined();
        expect(asked).toHaveLength(2);
      }),
    ),
  );

  it.effect("says nothing of the version it is", () =>
    withStandIn(() =>
      Effect.gen(function* () {
        latest = "0.0.1";
        yield* command();
        expect(yield* command()).toBeUndefined();
      }),
    ),
  );

  it.effect("never asks in CI, opted out, or with stderr not a terminal", () =>
    withStandIn(() =>
      Effect.gen(function* () {
        yield* command({ ...release, ci: "true" });
        yield* command({ ...release, optedOut: "1" });
        yield* command({ ...release, stderrIsTerminal: false });
        expect(asked).toEqual([]);
      }),
    ),
  );

  it.effect("a registry that does not answer is silent, and asked again", () =>
    withStandIn(
      () =>
        Effect.gen(function* () {
          expect(yield* command()).toBeUndefined();
          const again = yield* UpdateCheck.prepare(release);
          expect(Option.isSome(again.asking)).toBe(true);
        }),
      "http://127.0.0.1:9",
    ),
  );

  it.effect("a file it cannot read is nothing kept", () =>
    withStandIn((directory) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(`${directory}/update-check.json`, "{ nope");
        expect(yield* command()).toBeUndefined();
        expect(yield* command()).toBe(said);
      }),
    ),
  );

  it.effect("a development build never asks, and runs its command", () =>
    withStandIn(() =>
      Effect.gen(function* () {
        const result = yield* UpdateCheck.alongside(Effect.succeed("ran"));
        expect(result).toBe("ran");
        expect(asked).toEqual([]);
      }),
    ),
  );
});
