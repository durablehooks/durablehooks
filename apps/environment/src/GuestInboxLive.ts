/** Bind the temporary inbox to its own storage and its own expiry alarm. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy";
import { Effect } from "effect";
import { GuestInbox } from "./GuestInbox.ts";
import * as GuestInboxCore from "./GuestInboxCore.ts";

export default GuestInbox.make(
  Effect.gen(function* () {
    const { storage } = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      const runtime = yield* Effect.context<RuntimeContext>();
      const run = <A>(work: Effect.Effect<A, never, RuntimeContext>) =>
        Effect.provideContext(work, runtime);
      return yield* GuestInboxCore.make(
        {
          get: (key) => run(storage.get(key)),
          getMany: (keys) => run(storage.get([...keys])),
          put: (key, value) => run(storage.put(key, value)),
          putAll: (entries) => run(storage.put({ ...entries })),
          deleteMany: (keys) => Effect.asVoid(run(storage.delete([...keys]))),
          deleteAll: run(storage.deleteAll()),
        },
        { set: (at) => run(storage.setAlarm(at)) },
      );
    });
  }),
);
