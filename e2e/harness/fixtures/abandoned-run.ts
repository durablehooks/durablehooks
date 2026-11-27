/**
 * A test runner that starts Acme and a stack, says so, and waits to be
 * killed. The harness test SIGKILLs it, so none of its finalizers run, and
 * then checks that the reaper cleans up after it.
 */
import { Console, Effect, Layer, Option } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as LocalStack from "../../support/LocalStack.ts";
import * as World from "../../support/World.ts";

const program = Effect.gen(function* () {
  const stack = yield* LocalStack.start({ signIn: false });
  const local = Option.getOrThrow(stack.local);
  yield* Console.log(
    `READY ${local.stage} ${local.ingestPort} ${local.apiPort}`,
  );
  return yield* Effect.never;
}).pipe(
  Effect.scoped,
  Effect.provide(Layer.provideMerge(Acme.local, World.Base)),
);

await Effect.runPromise(program);
