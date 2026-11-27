#!/usr/bin/env bun
/**
 * Removes what killed end-to-end runs left behind: their processes, and the
 * files their stages left in `.alchemy/`.
 *
 *   bun e2e/reap.ts
 *
 * Every `bun run test:e2e` does this first, so it is only needed by hand
 * after a run was killed and before the next. Runs that are still going are
 * left alone. See `e2e/support/Reaper.ts`.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect } from "effect";
import * as Reaper from "./support/Reaper.ts";

Reaper.reap().pipe(
  Effect.flatMap((reaped) => Console.log(Reaper.describe(reaped))),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain,
);
