#!/usr/bin/env bun
/**
 * Says whether the instances of `bun run e2e:up` are up, where, and how
 * much of the sign-up pool runs have used.
 *
 *   bun run e2e:status
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Option } from "effect";
import * as Instances from "./support/Instances.ts";

const program = Effect.gen(function* () {
  const written = yield* Instances.read;
  if (Option.isNone(written)) {
    return yield* Console.log(
      "No instances are up. Start them with `bun run e2e:up`.",
    );
  }
  if (!Instances.isUp(written.value)) {
    return yield* Console.log(
      `Starting: pid ${written.value.runner.pid} is bringing instances up.`,
    );
  }
  const answering = yield* Instances.find;
  const { runner, acme, open, hosted, poolSize } = written.value;
  const taken = yield* Instances.accountsTaken;
  yield* Console.log(
    [
      Option.isSome(answering)
        ? `Up: pid ${runner.pid}, started ${runner.startedAt}.`
        : `Not answering: the file names pid ${runner.pid}, which is gone or not serving. The next run reaps it.`,
      "",
      `  Acme                ${acme.url}`,
      `  sign-in off  API    http://localhost:${open.apiPort}    ingest http://localhost:${open.ingestPort}    (${open.stage})`,
      hosted === null
        ? "  sign-in on   not started: a run of the local journeys alone"
        : `  sign-in on   API    http://localhost:${hosted.apiPort}    ingest http://localhost:${hosted.ingestPort}    (${hosted.stage})`,
      "",
      `  sign-up pool: ${taken} of ${poolSize} addresses used`,
    ].join("\n"),
  );
  if (Option.isNone(answering)) {
    yield* Effect.sync(() => void (process.exitCode = 1));
  }
}).pipe(Effect.provide(BunServices.layer));

BunRuntime.runMain(program);
