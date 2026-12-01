/**
 * The receivers' part: an attempt arrives at `/hooks/<receiver>`, is
 * recorded, and is answered as its event's plan says.
 *
 * The receivers are public, and an event's name can be worked out from the
 * clock. So only an attempt that carries the event's token (`x-acme-token`,
 * which only Acme can make) for an event in the ledger is recorded;
 * anything else is answered 404 and kept nowhere, so nobody on the internet
 * can fill the database or make an event look wrong. `claims` says which
 * event a request is for from its headers alone, so the route can turn a
 * stranger away before it reads a body. What is recorded is what the
 * check needs and nothing more: the ids and number the service sent, the
 * time, a hash of the body, whether the signature still verifies, which of
 * the sender's headers did not arrive, whether the hop's did, and what was
 * answered. Never the body or a header's value.
 *
 * An attempt of a `verified` event is also checked for its signatures as
 * it arrives (`ArrivedSignatures`): the Stripe signature, as Stripe's own
 * check reads it, with the source's secret (which is then what
 * `signatureOk` says); the service's own, as the Standard Webhooks
 * specification says, with the destination's signing secret
 * (`DestinationSecrets`, waited for a few seconds at most, read again
 * before a signature is said to fail, since the one kept may have been
 * rolled, and `unchecked` when it could not be read: Acme's failing); the times each carries, the
 * `webhook-id`, and `x-durablehooks-verified`. An attempt of any other
 * event carries the service's headers too, and they are not looked at.
 */
import { CanaryEventId } from "@durablehooks/api/Canary";
import { DateTime, Duration, Effect, Option, Redacted, Schema } from "effect";
import { Answer, answerFor } from "../domain/Answer.ts";
import { Arrival, ArrivedSignatures } from "../domain/Arrival.ts";
import * as OurSignature from "../domain/OurSignature.ts";
import type { Plan } from "../domain/Plan.ts";
import { acmeEventHeader, acmeTokenHeader } from "../domain/Scenario.ts";
import * as Signing from "../domain/Signing.ts";
import * as Webhook from "../domain/Webhook.ts";
import {
  DestinationSecrets,
  receiverWaitSeconds,
} from "./DestinationSecrets.ts";
import { Ledger } from "./Ledger.ts";
import { Settings } from "./Settings.ts";

export const deliveryIdHeader = "x-durablehooks-delivery-id";
export const requestIdHeader = "x-durablehooks-request-id";
export const attemptHeader = "x-durablehooks-attempt";

/** What receiving needs: the ledger, the signing secret, and crypto. */
export type ReceiveServices = Effect.Services<ReturnType<typeof receive>>;

/** What a receiver answers an attempt for no event it knows. */
export const notOurs = new Answer({ status: 404, delaySeconds: 0 });

const decodeEventId = Schema.decodeUnknownOption(CanaryEventId);
const AttemptNumber = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
);
const decodeAttempt = Schema.decodeUnknownOption(AttemptNumber);

/**
 * The event a request's headers name, if they also carry its token. Reads
 * no body and no database.
 */
export const claims = Effect.fn("Receiver.claims")(function* (
  headers: Readonly<Record<string, string>>,
) {
  const settings = yield* Settings;
  const id = decodeEventId(headers[acmeEventHeader]);
  if (Option.isNone(id)) {
    return Option.none<CanaryEventId>();
  }
  const ours = yield* Signing.verifyEventToken(
    Redacted.value(settings.signingSecret),
    id.value,
    headers[acmeTokenHeader],
  );
  return ours ? id : Option.none<CanaryEventId>();
});

/** The header that says whether the service verified the request. */
export const verifiedHeader = "x-durablehooks-verified";

/** `x-durablehooks-verified`, as the few words it may be. */
const verifiedOf = (value: string | undefined) =>
  value === undefined
    ? null
    : value === "true" || value === "false"
      ? value
      : ("other" as const);

/**
 * The signatures on an attempt of a `verified` event, checked as a
 * receiver of the provider's and of the service's would check them.
 */
const signaturesOf = Effect.fn("Receiver.signaturesOf")(function* (
  plan: Plan,
  receiver: string,
  headers: Readonly<Record<string, string>>,
  body: Uint8Array,
  signingSecret: string,
) {
  const sourceSecret = yield* Signing.sourceSecret(signingSecret, plan.source);
  const stripe = yield* Signing.stripeCheck(
    sourceSecret,
    headers[Signing.stripeHeader],
    body,
  );
  const destinationSecrets = yield* DestinationSecrets;
  const within = Effect.timeout(Duration.seconds(receiverWaitSeconds));
  const secret = yield* destinationSecrets
    .get(receiver)
    .pipe(within, Effect.option);
  const first = Option.isNone(secret)
    ? "unchecked"
    : yield* OurSignature.verify(Redacted.value(secret.value), headers, body);
  // The secret kept may have been rolled since: one that fails is checked
  // again with the secret read now, and unread is Acme's failing.
  const again =
    first === "fails"
      ? yield* destinationSecrets.reread(receiver).pipe(within, Effect.option)
      : Option.none();
  const ours =
    first !== "fails"
      ? first
      : Option.isNone(again)
        ? "unchecked"
        : yield* OurSignature.verify(
            Redacted.value(again.value),
            headers,
            body,
          );
  const webhookId = headers[OurSignature.idHeader];
  return new ArrivedSignatures({
    providerTimestamp: stripe.timestamp,
    providerMatches: stripe.matches,
    webhookId:
      webhookId === undefined || webhookId === ""
        ? null
        : webhookId.slice(0, 256),
    webhookTimestamp: OurSignature.timestampOf(headers),
    ours,
    verified: verifiedOf(headers[verifiedHeader]),
  });
});

/** Records an attempt that arrived and says how to answer it. */
export const receive = Effect.fn("Receiver.receive")(function* (input: {
  readonly receiver: string;
  /** Lower-cased names, as a server gives them. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}) {
  const ledger = yield* Ledger;
  const settings = yield* Settings;
  // When it arrived, before anything is worked out about it.
  const now = yield* DateTime.now;
  const id = yield* claims(input.headers);
  if (Option.isNone(id)) {
    return notOurs;
  }
  const event = yield* ledger.find(id.value);
  if (Option.isNone(event)) {
    return notOurs;
  }
  const { plan } = event.value;
  const attempt = Option.getOrNull(decodeAttempt(input.headers[attemptHeader]));
  const destination = plan.destinations.find(
    (candidate) => candidate.receiver === input.receiver,
  );
  // A receiver the event's source is not connected to answers as a stranger
  // would, and the arrival is kept: it is the check's to say it is wrong.
  const answer =
    destination === undefined
      ? notOurs
      : answerFor(destination.answers, attempt ?? 1, now);
  const signatures =
    plan.signed === "verified" && destination !== undefined
      ? yield* signaturesOf(
          plan,
          input.receiver,
          input.headers,
          input.body,
          Redacted.value(settings.signingSecret),
        )
      : undefined;
  // A verifying source's signature is made fresh with its own secret;
  // any other's arrives as Acme sent it.
  const signatureOk =
    signatures !== undefined
      ? signatures.providerMatches
      : yield* Signing.verify(
          plan.provider,
          Redacted.value(settings.signingSecret),
          input.headers,
          input.body,
        );
  yield* ledger.arrive(
    id.value,
    new Arrival({
      receiver: input.receiver,
      deliveryId: input.headers[deliveryIdHeader] ?? null,
      requestId: input.headers[requestIdHeader] ?? null,
      attempt,
      arrivedAt: now,
      bodyHash: yield* Webhook.hashOf(input.body),
      signatureOk,
      missingHeaders: plan.ownHeaders.filter(
        (name) => input.headers[name] === undefined,
      ),
      hopArrived: input.headers[plan.hopHeader] === Webhook.hopValue,
      answeredStatus: answer.status,
      answeredDelaySeconds: answer.delaySeconds,
      repeats: 0,
      ...(signatures === undefined ? {} : { signatures }),
    }),
  );
  return answer;
});
