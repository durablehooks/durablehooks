/**
 * `CanaryApi`, served: the report, the list of events and one event, behind
 * the report token. The admin Worker of the service reads it with a client
 * derived from the same contract (`@durablehooks/api/Canary`), and the
 * control plane shows what it says as it is.
 *
 * A ledger that cannot answer is `CanaryUnavailable`, a 503: nothing is
 * known about the service from that.
 */
import {
  CanaryApi,
  CanaryAuthentication,
  CanaryEventNotFound,
  CanaryReader,
  CanaryUnauthorized,
  CanaryUnavailable,
  defaultEventPageSize,
} from "@durablehooks/api/Canary";
import { DateTime, Effect, Layer, Option } from "effect";
import { Digest } from "effect/crypto";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import type { LedgerError } from "../application/Ledger.ts";
import * as Report from "../application/Report.ts";
import { Settings } from "../application/Settings.ts";
import * as BearerToken from "./BearerToken.ts";

const unavailable = <A, R>(effect: Effect.Effect<A, LedgerError, R>) =>
  Effect.mapError(
    effect,
    (error) =>
      new CanaryUnavailable({
        message: `The canary's ledger could not answer: ${error.message}`,
      }),
  );

/** Lets in only a request with the report token. */
export const authentication = Layer.effect(
  CanaryAuthentication,
  Effect.gen(function* () {
    const settings = yield* Settings;
    const digest = yield* Digest.Digest;
    return (handler) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const allowed = yield* BearerToken.matches(
          request.headers["authorization"],
          settings.reportToken,
        ).pipe(Effect.provideService(Digest.Digest, digest));
        if (!allowed) {
          return yield* new CanaryUnauthorized({
            message: "Send the canary's report token as a bearer token.",
          });
        }
        return yield* Effect.provideService(handler, CanaryReader, {
          authorized: true,
        });
      });
  }),
);

export const report = HttpApiBuilder.group(CanaryApi, "report", (handlers) =>
  handlers
    .handle("get", () =>
      DateTime.now.pipe(Effect.flatMap(Report.report), unavailable),
    )
    .handle("events", ({ query }) =>
      Report.events({
        limit: query.limit ?? defaultEventPageSize,
        before: query.before,
        scenario: query.scenario,
        verdict: query.verdict,
      }).pipe(unavailable),
    )
    .handle("event", ({ params }) =>
      DateTime.now.pipe(
        Effect.flatMap((now) => Report.event(params.eventId, now)),
        unavailable,
        Effect.flatMap((found) =>
          Option.isSome(found)
            ? Effect.succeed(found.value)
            : Effect.fail(new CanaryEventNotFound({ eventId: params.eventId })),
        ),
      ),
    ),
);

/** The contract's routes, with their handlers and the token's check. */
export const layer = HttpApiBuilder.layer(CanaryApi).pipe(
  Layer.provide(report),
  Layer.provide(authentication),
);
