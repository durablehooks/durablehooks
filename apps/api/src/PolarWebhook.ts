import { workspaceOf } from "@durablehooks/billing/domain/Subscription";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import {
  DateTime,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
  Layer,
} from "effect";
import { Base64 } from "effect/encoding";
import { Mac, SecureRandom } from "effect/crypto";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const scheme = Presets.resolve("standard-webhooks");
const envelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String })),
);
const event = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      data: Schema.Struct({
        customer: Schema.Struct({
          external_id: Schema.NonEmptyString,
          organization_id: Schema.NonEmptyString,
        }),
      }),
    }),
  ),
);
export const verified = Effect.fn("PolarWebhook.verify")(function* (
  secret: Redacted.Redacted<string>,
  headers: Readonly<Record<string, string>>,
  body: Uint8Array,
) {
  // Polar switched to Standard Webhooks in September 2026. Older
  // endpoints sign with the full secret as UTF-8, including its prefix.
  const raw = Redacted.value(secret);
  if (!raw.trim()) return false;
  const standard = scheme.key(secret, "current");
  const legacy = scheme.key(
    Redacted.make("whsec_" + Base64.encode(new TextEncoder().encode(raw))),
    "current",
  );
  if (Result.isFailure(legacy)) return false;
  return (yield* scheme.verify(
    { headers, body },
    Result.isSuccess(standard)
      ? [standard.success, legacy.success]
      : [legacy.success],
    yield* DateTime.now,
  )).verified;
});
const answer = (status: number) =>
  HttpServerResponse.empty({
    status,
    headers: { "cache-control": "no-store" },
  });
export const route = <E>(
  secret: Redacted.Redacted<string> | undefined,
  organization: string | undefined,
  accept: (
    id: string,
    workspace: string,
    now: number,
  ) => Effect.Effect<void, E>,
) =>
  HttpRouter.add(
    "POST",
    "/v1/billing/polar",
    Effect.gen(function* () {
      if (!secret || !organization) return answer(404);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const id = request.headers["webhook-id"];
      if (!id || Number(request.headers["content-length"]) > 1048576)
        return answer(403);
      const body = new Uint8Array(yield* request.arrayBuffer);
      if (
        body.length > 1048576 ||
        !(yield* verified(secret, request.headers, body))
      )
        return answer(403);
      const text = new TextDecoder().decode(body);
      const header = envelope(text);
      if (Option.isNone(header)) return answer(400);
      if (!header.value.type.startsWith("subscription.")) return answer(202);
      const decoded = event(text);
      if (Option.isNone(decoded)) return answer(400);
      const customer = decoded.value.data.customer;
      if (customer.organization_id !== organization) return answer(403);
      yield* accept(
        id,
        workspaceOf(customer.external_id),
        DateTime.toEpochMillis(yield* DateTime.now),
      );
      return answer(202);
    }).pipe(
      Effect.provide(
        Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
      ),
      Effect.catch(() => Effect.succeed(answer(503))),
    ),
  );
