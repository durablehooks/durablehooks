#!/usr/bin/env bun
/**
 * Stops the instances `bun run e2e:up` is keeping up, from another
 * terminal, the way Ctrl-C there would: it sends that process SIGINT and
 * waits until it has stopped everything and exited.
 *
 *   bun run e2e:down
 *
 * If the process is already dead, its leftovers are reaped instead.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Option, Schedule } from "effect";
import * as Instances from "./support/Instances.ts";
import * as ProcessTable from "./support/ProcessTable.ts";
import * as Reaper from "./support/Reaper.ts";

const program = Effect.gen(function* () {
  const found = yield* Instances.read;
  if (Option.isNone(found)) {
    return yield* Console.log("No instances are up.");
  }
  const { runner } = found.value;
  const alive = Effect.map(
    ProcessTable.snapshot,
    (table) => ProcessTable.sameAs(table, runner) !== undefined,
  );
  if (yield* alive) {
    yield* Console.log(`Stopping the instances of pid ${runner.pid}...`);
    yield* Effect.sync(() => process.kill(runner.pid, "SIGINT"));
    const stopped = yield* alive.pipe(
      Effect.repeat({
        until: (still) => !still,
        schedule: Schedule.spaced("200 millis"),
      }),
      Effect.timeoutOption("90 seconds"),
    );
    if (Option.isNone(stopped)) {
      yield* Console.error(
        `pid ${runner.pid} is still running after 90 seconds. Stop it with Ctrl-C in its terminal.`,
      );
      return yield* Effect.sync(() => void (process.exitCode = 1));
    }
  }
  const reaped = yield* Reaper.reap();
  yield* Console.log(
    reaped.length === 0 ? "Stopped." : `Stopped.\n${Reaper.describe(reaped)}`,
  );
}).pipe(Effect.provide(BunServices.layer));

BunRuntime.runMain(program);
