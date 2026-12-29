import { describe, expect, test } from "bun:test";
import { Duration, Effect, Exit, Fiber, Option, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { decide, Packument, read } from "../Latest.ts";

/** The registry's answer: versions, those deprecated, and the tags. */
const onNpm = (
  latest: string,
  versions: ReadonlyArray<string>,
  deprecated: ReadonlyArray<string> = [],
) =>
  Schema.decodeUnknownSync(Packument)({
    name: "durablehooks",
    "dist-tags": { latest, next: versions.at(-1) },
    versions: Object.fromEntries(
      versions.map((version) => [
        version,
        deprecated.includes(version) ? { deprecated: "Broken" } : {},
      ]),
    ),
  });

const promotes = (packument: Packument) =>
  Effect.runPromise(
    decide(Effect.succeed(packument), Option.none()).pipe(
      Effect.map(Option.getOrNull),
    ),
  );

describe("which version latest installs", () => {
  test("nothing to do when it is the newest", async () => {
    expect(await promotes(onNpm("0.0.8", ["0.0.7", "0.0.8"]))).toBeNull();
  });

  test("a new release", async () => {
    expect(await promotes(onNpm("0.0.8", ["0.0.8", "0.0.9"]))).toBe("0.0.9");
  });

  test("approving an older version last does not move it back", async () => {
    // What happened to 0.0.8 when 0.0.6 was approved after it.
    expect(await promotes(onNpm("0.0.6", ["0.0.8", "0.0.6"]))).toBe("0.0.8");
  });

  test("0.0.10 is newer than 0.0.9", async () => {
    expect(await promotes(onNpm("0.0.9", ["0.0.10", "0.0.9"]))).toBe("0.0.10");
  });

  test("deprecating a release goes back to the one before", async () => {
    expect(await promotes(onNpm("0.0.9", ["0.0.8", "0.0.9"], ["0.0.9"]))).toBe(
      "0.0.8",
    );
  });

  test("undoing a deprecation, which leaves an empty message", async () => {
    const packument = Schema.decodeUnknownSync(Packument)({
      "dist-tags": { latest: "0.0.8" },
      versions: { "0.0.8": {}, "0.0.9": { deprecated: "" } },
    });
    expect(await promotes(packument)).toBe("0.0.9");
  });

  test("never a prerelease, or a version outside 0.0.x", async () => {
    expect(
      await promotes(
        onNpm("0.0.8", ["0.0.0-stage", "0.0.8", "0.0.9-beta.1", "1.0.0"]),
      ),
    ).toBeNull();
  });

  test("fails when every release is deprecated", async () => {
    const exit = await Effect.runPromiseExit(
      decide(
        Effect.succeed(onNpm("0.0.8", ["0.0.0-stage", "0.0.8"], ["0.0.8"])),
        Option.none(),
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });
});

describe("waiting for a version just approved", () => {
  const listedAfter = (reads: number) => {
    let read = 0;
    return Effect.sync(() =>
      onNpm("0.0.8", read++ < reads ? ["0.0.8"] : ["0.0.8", "0.0.9"]),
    );
  };
  const run = (reads: number) =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.exit(decide(listedAfter(reads), Option.some("0.0.9"))),
      );
      yield* TestClock.adjust(Duration.minutes(10));
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);

  test("decides once npm lists it", async () => {
    expect(await run(3)).toEqual(Exit.succeed(Option.some("0.0.9")));
  });

  test("fails rather than calling latest right when npm never does", async () => {
    expect(Exit.isFailure(await run(1000))).toBe(true);
  });

  test("sees through a CDN that keeps every address for five minutes", async () => {
    const kept = new Map<string, unknown>();
    let approved = false;
    const cdn = HttpClient.make((request, url) =>
      Effect.sync(() => {
        const body = kept.get(url.href) ?? {
          "dist-tags": { latest: "0.0.8" },
          versions: { "0.0.8": {}, ...(approved ? { "0.0.9": {} } : {}) },
        };
        kept.set(url.href, body);
        return HttpClientResponse.fromWeb(request, Response.json(body));
      }),
    );
    const now = read.pipe(Effect.provideService(HttpClient.HttpClient, cdn));
    await Effect.runPromise(now);
    approved = true;
    const packument = await Effect.runPromise(now);
    expect(Object.keys(packument.versions)).toContain("0.0.9");
  });
});
