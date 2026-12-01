/**
 * `CanaryApi`, served: the report, the list of events and one event, and
 * runs (`POST /runs`, `application/Run.ts`), behind the report token. The
 * admin Worker of the service calls it with a client derived from the same
 * contract (`@durablehooks/api/Canary`), and the control plane shows what
 * it says as it is.
 *
 * A ledger that cannot answer is `CanaryUnavailable`, a 503: nothing is
 * known about the service from that. A run that could send nothing is
 * `CanaryCannotSend`, with Acme's own sentence for why.
 */
import {
  CanaryApi,
  CanaryAuthentication,
  CanaryCannotSend,
  CanaryEventNotFound,
  CanaryReader,
  CanaryRun,
  CanaryRunEvent,
  CanaryUnauthorized,
  CanaryUnavailable,
  CanaryUnknownScenario,
  defaultEventPageSize,
} from "@durablehooks/api/Canary";
import { DateTime, Effect, Layer, Option } from "effect";
import { Digest } from "effect/crypto";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import type { LedgerError } from "../application/Ledger.ts";
import * as Report from "../application/Report.ts";
import * as Run from "../application/Run.ts";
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

/**
 * What a ledger that failed midway in a run means: if it was recording
 * ingest's answers, the events were sent, and are judged on what arrives.
 */
const ledgerFailedInRun = (error: LedgerError) =>
  new CanaryUnavailable({
    message:
      error.operation === "Ledger.recordSends"
        ? `Acme sent the events but its ledger could not record ingest's answers (${error.message}): they are judged on what arrives for them.`
        : `The canary's ledger could not answer: ${error.message}`,
  });

export const runs = HttpApiBuilder.group(CanaryApi, "runs", (handlers) =>
  handlers.handle("fire", ({ payload }) =>
    DateTime.now.pipe(
      Effect.flatMap((now) => Run.fire(payload.scenarios, now)),
      Effect.tap((result) => Effect.logInfo("run", result)),
      Effect.map(
        (result) =>
          new CanaryRun({
            sentAt: result.sentAt,
            events: result.events.map(
              (event) =>
                new CanaryRunEvent({ id: event.id, scenario: event.scenario }),
            ),
            unsent: result.unsent,
          }),
      ),
      Effect.catchTags({
        UnknownScenario: (error) =>
          Effect.fail(
            new CanaryUnknownScenario({
              scenarios: error.names,
              message: error.message,
            }),
          ),
        CannotSend: (error) =>
          Effect.logError("a run sent nothing", error).pipe(
            Effect.andThen(
              Effect.fail(new CanaryCannotSend({ message: error.message })),
            ),
          ),
        LedgerError: (error) => Effect.fail(ledgerFailedInRun(error)),
      }),
    ),
  ),
);

/** The contract's routes, with their handlers and the token's check. */
export const layer = HttpApiBuilder.layer(CanaryApi).pipe(
  Layer.provide(report),
  Layer.provide(runs),
  Layer.provide(authentication),
);
