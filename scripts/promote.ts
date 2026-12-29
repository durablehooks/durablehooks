/**
 * Says which version Release dh should point `latest` at, as the step output
 * `version`, left empty when `latest` is right. `PROMOTE_VERSION` is a
 * version just approved, waited for until npm lists it. See
 * `stage/Latest.ts` for the rule.
 */
import { appendFile } from "node:fs/promises";
import { BunRuntime } from "@effect/platform-bun";
import { Config, Console, Effect, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { decide, read } from "./stage/Latest.ts";

Effect.gen(function* () {
  const expected = yield* Config.String("PROMOTE_VERSION").pipe(
    Config.withDefault(""),
  );
  const version = yield* decide(
    read,
    expected === "" ? Option.none() : Option.some(expected),
  );
  yield* Console.log(
    Option.match(version, {
      onNone: () => "latest is right.",
      onSome: (version) => `latest should be ${version}.`,
    }),
  );
  const output = yield* Config.option(Config.String("GITHUB_OUTPUT"));
  if (Option.isSome(output) && Option.isSome(version)) {
    const line = `version=${version.value}\n`;
    yield* Effect.promise(() => appendFile(output.value, line));
  }
}).pipe(Effect.provide(FetchHttpClient.layer), BunRuntime.runMain);
