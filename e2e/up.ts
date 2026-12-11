#!/usr/bin/env bun
/**
 * Starts the instances end-to-end runs fire at, and keeps them up until
 * Ctrl-C (or `bun run e2e:down` from another terminal):
 *
 *   bun run e2e:up
 *
 * Acme, the stack with sign-in off and the stack with sign-in on, started
 * once under the same supervised harness a run uses, and described in
 * `.alchemy/e2e/instances.json` for runs to attach to (`support/Instances.ts`).
 * `alchemy dev` reloads on file changes, so product changes reach them
 * without a restart. Stopping them stops every process and removes every
 * file their stages left, as a run does; if this process is killed outright,
 * the next run or `bun run e2e:reap` cleans up after it.
 */
import { BunRuntime } from "@effect/platform-bun";
import { Console, Effect, Option } from "effect";
import * as Instances from "./support/Instances.ts";
import * as Reaper from "./support/Reaper.ts";
import * as World from "./support/World.ts";

const program = Effect.gen(function* () {
  const reaped = yield* Reaper.reap();
  if (reaped.length > 0) yield* Console.error(Reaper.describe(reaped));
  const running = yield* Instances.find;
  if (Option.isSome(running)) {
    yield* Console.error(
      `Instances are already up (pid ${running.value.runner.pid}). Stop them with \`bun run e2e:down\`.`,
    );
    return yield* Effect.sync(() => void (process.exitCode = 1));
  }
  yield* Console.error("Starting Acme and both stacks...");
  const { instances, open, hosted } = yield* Instances.start({
    followEdits: true,
    stacks: "both",
  });
  yield* Console.log(
    [
      `Up in ${(instances.startedInMillis / 1000).toFixed(1)}s. Runs of \`bun run test:e2e\` now attach.`,
      "",
      `  Acme                ${instances.acme.url}`,
      `  sign-in off  API    ${open.apiUrl}    ingest ${open.ingestUrl}    (${open.name})`,
      ...Option.match(hosted, {
        onNone: () => [],
        onSome: (stack) => [
          `  sign-in on   API    ${stack.apiUrl}    ingest ${stack.ingestUrl}    (${stack.name})`,
        ],
      }),
      "",
      `  described in ${Instances.file}`,
      `  sign-up pool: ${instances.poolSize} addresses`,
      "",
      "Ctrl-C, or `bun run e2e:down` from another terminal, stops them.",
    ].join("\n"),
  );
  return yield* Effect.never;
}).pipe(
  Effect.scoped,
  Effect.catchTag("AlreadyClaimed", (claimed) =>
    Effect.gen(function* () {
      yield* Console.error(
        `pid ${claimed.pid} already has instances up, or is starting them. Stop them with \`bun run e2e:down\`.`,
      );
      process.exitCode = 1;
    }),
  ),
  Effect.provide(World.Base),
);

BunRuntime.runMain(program);
