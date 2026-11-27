/**
 * A test runner that only makes its temporary directory, says where, and
 * waits to be killed. It starts no process, so the directory's own ledger
 * entry is the only record of it. The harness test SIGKILLs it and checks
 * that the reaper removes the directory.
 */
import { Console, Effect } from "effect";
import { RunDirectory } from "../../support/RunDirectory.ts";
import * as World from "../../support/World.ts";

const program = Effect.gen(function* () {
  const run = yield* RunDirectory;
  yield* Console.log(`READY ${run.path}`);
  return yield* Effect.never;
}).pipe(Effect.scoped, Effect.provide(World.Base));

await Effect.runPromise(program);
