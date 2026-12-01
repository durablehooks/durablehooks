/**
 * The signing secrets the service signs Acme's deliveries with, one per
 * destination, read from the API (`GET .../destinations/:name/secret`) and
 * kept in the isolate for ten minutes: the tick reads one to know the
 * `verified` scenario can be checked, and a receiver needs it to check the
 * service's signature on an attempt as it arrives.
 *
 * A receiver may run in an isolate no tick has run in, so one that finds
 * none kept reads it itself, once, given a few seconds. What it could not
 * read is said by the arrival as `unchecked`: Acme's failing, never the
 * service's. Kept only in memory, never in the ledger or a log.
 */
import { Clock, Context, Effect, Layer, Redacted, Ref } from "effect";
import { Service, type ServiceError } from "./Service.ts";

/** How long a secret read is kept. */
const keptMillis = 10 * 60_000;

/** How long a receiver waits for one, so its answer is not held up. */
export const receiverWaitSeconds = 5;

export class DestinationSecrets extends Context.Service<
  DestinationSecrets,
  {
    /** The destination's signing secret, as kept or read now. */
    readonly get: (
      destination: string,
    ) => Effect.Effect<Redacted.Redacted<string>, ServiceError>;
  }
>()("acme/application/DestinationSecrets") {
  /** Over a service: the tests give the model of one. */
  static readonly make = (service: Context.Service.Shape<typeof Service>) =>
    Effect.gen(function* () {
      const kept = yield* Ref.make(
        new Map<
          string,
          { readonly secret: Redacted.Redacted<string>; readonly at: number }
        >(),
      );
      const get = Effect.fn("DestinationSecrets.get")(function* (
        destination: string,
      ) {
        const now = yield* Clock.currentTimeMillis;
        const known = (yield* Ref.get(kept)).get(destination);
        if (known !== undefined && now - known.at < keptMillis) {
          return known.secret;
        }
        const secret = yield* service.destinationSecret(destination);
        yield* Ref.update(kept, (all) =>
          new Map(all).set(destination, { secret, at: now }),
        );
        return secret;
      });
      return DestinationSecrets.of({ get });
    });

  static readonly layer = Layer.effect(
    DestinationSecrets,
    Effect.gen(function* () {
      return yield* DestinationSecrets.make(yield* Service);
    }),
  );
}
