/**
 * The use case of signing a delivery as it is handed out: the headers it
 * carries for signatures (docs/signatures.md, "Signing, when a delivery is
 * handed out"), from the destination's signing secrets and, when the
 * provider's signature is made fresh, the source's secrets in force.
 *
 * Its caller says everything about the delivery: which destination, the
 * delivery's identifier, the request's headers and body, the source and
 * its scheme as routing has them now, the verdict stored with the request,
 * and the time. What to make of those is `DeliveryHeaders`'; this finds
 * the keys, and only the ones it needs: a source's secrets are decrypted
 * only when its signature is to be made fresh.
 *
 * A destination's first secret is made here if it has none
 * (`Secrets.signingSecrets`), which writes, so whoever calls this from a
 * call to the environment must publish that call's writes.
 *
 * **Not signed is not sent.** A key that cannot be read, a secret that
 * does not decrypt, or storage that fails, fails the call: never headers
 * without our signature, never a provider's header passed off as fresh.
 * A source with no key in force now is not a failure: its header goes as
 * it was sent.
 *
 * Nothing of a secret, a key or a signature is put in a span, a log line
 * or an error: a span says which headers were set and whether the
 * provider's was made fresh.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Array as Arr,
  Context,
  type DateTime,
  Effect,
  Layer,
  Option,
} from "effect";
import { Mac } from "effect/crypto";
import * as DeliveryHeaders from "../domain/DeliveryHeaders.ts";
import * as OurSignature from "../domain/OurSignature.ts";
import type { Scheme } from "../domain/Scheme.ts";
import type { SignedRequest } from "../domain/SignedRequest.ts";
import type { SecretsKeyUnavailable, SecretUnreadable } from "./Cipher.ts";
import { Secrets } from "./Secrets.ts";
import { Verification } from "./Verification.ts";

/** A delivery about to be sent, as signing reads it. */
export interface DeliveryToSign {
  readonly environmentId: EnvironmentId;
  /** The destination's name: whose signing secrets sign it. */
  readonly destination: string;
  /** `webhook-id`, unless the sender's own is kept. */
  readonly deliveryId: string;
  readonly request: SignedRequest;
  /** The source the request came from, or `null` when its path named none. */
  readonly source: string | null;
  /** How routing says the source verifies now, or `undefined` if it does not. */
  readonly scheme: Scheme | undefined;
  /** The verdict stored with the request, or `null` if it was not checked. */
  readonly verdict: DeliveryHeaders.StoredVerdict | null;
  /** The hand-out's time: `webhook-timestamp`, and a fresh signature's. */
  readonly at: DateTime.Utc;
}

type Unreadable = SecretsKeyUnavailable | SecretUnreadable | PersistenceError;

export class Signing extends Context.Service<
  Signing,
  {
    readonly headers: (
      delivery: DeliveryToSign,
    ) => Effect.Effect<DeliveryHeaders.DeliveryHeaders, Unreadable>;
  }
>()("@durablehooks/signatures/application/Signing") {
  static readonly layer = Layer.effect(
    Signing,
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const verification = yield* Verification;
      const mac = yield* Mac.Mac;

      /** The destination's keys, the current first, its first made if none. */
      const destinationKeys = Effect.fnUntraced(function* (
        delivery: DeliveryToSign,
      ) {
        const inForce = yield* secrets.signingSecrets({
          environmentId: delivery.environmentId,
          name: delivery.destination,
        });
        const keys = Arr.getSuccesses(
          inForce.map((entry) =>
            OurSignature.key(entry.secret, entry.label.standing),
          ),
        );
        // Every signing secret is made here, as `whsec_` and base64: one
        // that makes no key is not one of ours.
        if (!Arr.isReadonlyArrayNonEmpty(keys)) {
          return yield* Effect.die(
            new Error("a destination's signing secret makes no key"),
          );
        }
        return keys;
      });

      /** The scheme and the source's keys, when its signature is made fresh. */
      const freshKeys = Effect.fnUntraced(function* (delivery: DeliveryToSign) {
        const scheme = DeliveryHeaders.remakes(
          delivery.verdict,
          delivery.scheme,
        );
        if (Option.isNone(scheme) || delivery.source === null) {
          return Option.none();
        }
        const keys = yield* verification.keys({
          environmentId: delivery.environmentId,
          source: delivery.source,
          scheme: scheme.value,
        });
        return Arr.isReadonlyArrayNonEmpty(keys)
          ? Option.some({ scheme: scheme.value, keys })
          : Option.none();
      });

      const headers = Effect.fn("Signing.headers")(function* (
        delivery: DeliveryToSign,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": delivery.deliveryId,
          "durablehooks.destination.name": delivery.destination,
        });
        const ours = yield* destinationKeys(delivery);
        const fresh = yield* freshKeys(delivery);
        const made = yield* DeliveryHeaders.make({
          deliveryId: delivery.deliveryId,
          request: delivery.request,
          at: delivery.at,
          verdict: delivery.verdict,
          fresh,
          ours,
        }).pipe(Effect.provideService(Mac.Mac, mac));
        yield* Effect.annotateCurrentSpan({
          "durablehooks.signing.headers": Object.keys(made.headers).join(","),
          "durablehooks.signing.fresh": made.fresh,
        });
        return made;
      });

      return Signing.of({ headers });
    }),
  );
}
