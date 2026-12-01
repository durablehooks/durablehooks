/**
 * Checking a held request again with the real check, as the environment
 * object makes it: the source's scheme from routing in force, its secrets
 * through the real cipher, and the request's timestamp read against when
 * it arrived, never against now. Signatures are made with `node:crypto`,
 * as Stripe makes them, apart from the code under test.
 *
 * A webhook held an hour ago for a wrong secret, with a five-minute
 * tolerance, passes once the secret is right; its delivery is then signed
 * as a verified request's is, with a fresh Stripe signature. A source
 * taken out of verifying releases what it held, with no verdict.
 */
import { describe, expect } from "bun:test";
import { createHmac } from "node:crypto";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { Rechecks } from "@durablehooks/delivery/application/Rechecks";
import { Requests } from "@durablehooks/delivery/application/Requests";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { Verification as Verdict } from "@durablehooks/delivery/domain/Verification";
import { Routing } from "@durablehooks/routing/application/Routing";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import {
  schemeOf,
  Verification,
} from "@durablehooks/signatures/application/Verification";
import { Check } from "@durablehooks/signatures/domain/Check";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option, Result, Schema } from "effect";
import { TestClock } from "effect/testing";
import { environmentId, receiveInput, SignedTestLayer } from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;

const body = '{"type":"payment_intent.succeeded"}';
const rightSecret = "whsec_stripe_endpoint_secret_1234";
const wrongSecret = "whsec_stripe_other_endpoint_9999";
const start = Date.UTC(2026, 11, 1, 12, 0, 0);
const startSeconds = start / 1000;

const routingWith = (verify: unknown) =>
  Schema.decodeUnknownSync(RoutingDefinition)({
    ...(verify === undefined ? {} : { sources: { stripe: { verify } } }),
    destinations: { billing: { url: billing.url } },
    connections: [{ source: "stripe", destination: "billing" }],
  });

/** Stripe's header at `seconds`, signed with the right secret. */
const stripeHeader = (seconds: number) =>
  `t=${seconds},v1=${createHmac("sha256", rightSecret)
    .update(`${seconds}.${body}`)
    .digest("hex")}`;

const encodeCheck = Schema.encodeSync(Schema.toCodecJson(Check));

/**
 * What the object reaches for a request from `stripe` at `at`: the
 * scheme routing says now, checked with the secrets in force now.
 */
const verdictAt = (
  request: Pick<ReceivedRequest, "headers" | "body" | "query">,
  at: DateTime.Utc,
) =>
  Effect.gen(function* () {
    const { definition } = yield* (yield* Routing).current;
    const source = SourceName.make("stripe");
    const scheme = Result.getOrThrow(
      schemeOf(source, definition.verifyOf(source)),
    );
    if (scheme === undefined) {
      return null;
    }
    const check = yield* (yield* Verification).check({
      environmentId,
      source,
      scheme,
      request,
      at,
    });
    return new Verdict({
      status: check.verified ? "verified" : "failed",
      mode: scheme.mode,
      reason:
        check.verdict._tag === "Failed" ? check.verdict.reason._tag : null,
      scheme: scheme.name,
      check: encodeCheck(check),
    });
  });

/** A webhook received as the object receives one, signed at `seconds`. */
const receive = (seconds: number) =>
  Effect.gen(function* () {
    const at = yield* DateTime.now;
    const headers = {
      "content-type": "application/json",
      "stripe-signature": stripeHeader(seconds),
    };
    const bytes = new TextEncoder().encode(body);
    const verification = yield* verdictAt(
      { headers, body: bytes, query: "" },
      at,
    );
    return yield* (yield* Requests).receive(
      receiveInput({
        headers,
        body: bytes,
        query: "",
        verification,
        targets: verification?.held ? [] : [billing],
        receivedAt: at,
      }),
    );
  });

/** The object's judge: read against when the request arrived. */
const judging = Effect.map(
  Effect.context<Routing | Verification>(),
  (services) => (request: ReceivedRequest) =>
    Effect.map(verdictAt(request, request.receivedAt), (verification) => ({
      verification,
      targets: [billing],
    })).pipe(Effect.provideContext(services)),
);

const setSecret = (secret: string) =>
  Effect.flatMap(Effect.service(Secrets), (secrets) =>
    secrets.setSource({
      environmentId,
      name: "stripe",
      secret: SigningSecret.make(secret),
      keepPreviousSeconds: 0,
      setBy: "usr_owner",
    }),
  );

const applyRouting = (verify: unknown) =>
  Effect.flatMap(Effect.service(Routing), (routing) =>
    routing.apply({ environmentId, definition: routingWith(verify) }),
  );

describe("Checking a held request again, with the real check", () => {
  it.effect(
    "held an hour ago for a wrong secret, it passes once the secret is right: its timestamp is read against its arrival",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* applyRouting("stripe");
        yield* setSecret(wrongSecret);
        const held = yield* receive(startSeconds - 10);
        expect(held.held).toBe(true);
        expect(held.request.verification?.reason).toBe("NoMatch");

        // An hour later, far past the five minutes allowed of now.
        yield* TestClock.adjust("1 hour");
        yield* setSecret(rightSecret);
        const checked = yield* (yield* Rechecks).checkAgain(
          held.request.id,
          yield* judging,
        );

        expect(checked.outcome).toBe("verified");
        expect(checked.deliveries).toHaveLength(1);
        const [deliveryId] = checked.deliveries;

        // Handed out as a verified request's delivery: with a Stripe
        // signature made fresh now, for the secret in force.
        const job = Option.getOrThrow(
          yield* (yield* Deliveries).claim(deliveryId!),
        );
        expect(job.headers["x-durablehooks-verified"]).toBe("true");
        const nowSeconds = startSeconds + 3600;
        expect(job.headers["stripe-signature"]).toBe(stripeHeader(nowSeconds));
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect("checked again with the secret still wrong, it stays held", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* applyRouting("stripe");
      const held = yield* receive(startSeconds);
      expect(held.request.verification?.reason).toBe("NoSecret");

      yield* setSecret(wrongSecret);
      const checked = yield* (yield* Rechecks).checkAgain(
        held.request.id,
        yield* judging,
      );
      expect(checked.outcome).toBe("held");
      // The reason is this check's: there is a secret now, and it is wrong.
      expect(checked.verification?.reason).toBe("NoMatch");
    }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "a source that no longer verifies releases it, and its delivery says nothing was checked",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* applyRouting("stripe");
        const held = yield* receive(startSeconds);
        yield* applyRouting(undefined);

        const checked = yield* (yield* Rechecks).checkAgain(
          held.request.id,
          yield* judging,
        );
        expect(checked.outcome).toBe("released");
        expect(checked.verification).toBeNull();
        const job = Option.getOrThrow(
          yield* (yield* Deliveries).claim(checked.deliveries[0]!),
        );
        expect(job.headers["x-durablehooks-verified"]).toBeUndefined();
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "a source that now only reports releases it, failed, and its delivery says so",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* applyRouting("stripe");
        yield* setSecret(wrongSecret);
        const held = yield* receive(startSeconds);
        yield* applyRouting({ as: "stripe", mode: "report" });

        const checked = yield* (yield* Rechecks).checkAgain(
          held.request.id,
          yield* judging,
        );
        expect(checked.outcome).toBe("released");
        expect(checked.verification).toMatchObject({
          status: "failed",
          mode: "report",
          reason: "NoMatch",
        });
        const job = Option.getOrThrow(
          yield* (yield* Deliveries).claim(checked.deliveries[0]!),
        );
        expect(job.headers["x-durablehooks-verified"]).toBe("false");
      }).pipe(Effect.provide(SignedTestLayer)),
  );
});
