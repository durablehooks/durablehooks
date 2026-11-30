/**
 * What the ingest Worker answers a sender, given where an address leads and
 * a way to store a request in an environment. The Worker only wires those
 * two to the directory and the objects; the answers are decided here, so
 * they are tested without either.
 *
 * A sender that gets a 200 can rely on the webhook being kept. Any other
 * answer tells it to send again: 404 and 405 and 413 for a request that
 * will never be kept as it is, 503 with `Retry-After` for one that was not
 * stored this time.
 *
 * An environment an operator suspended is answered 403 and keeps nothing:
 * a sender that tries again later delivers once it is resumed. One that was
 * deleted is answered as an address nobody has, and the address is
 * forgotten (`forget`), so an environment that later takes it is found.
 */
import { HttpMethod } from "@durablehooks/delivery/domain/HttpMethod";
import { maxBodyBytes } from "@durablehooks/delivery/domain/ReceivedRequest";
import type { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import type {
  IncomingRequest,
  PayloadTooLarge,
  Received,
} from "@durablehooks/delivery/application/Requests";
import type { EnvironmentGone } from "@durablehooks/environment/Environment";
import type { EnvironmentUnreachable } from "@durablehooks/environment/EnvironmentClient";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Cause, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as IngestRoute from "./IngestRoute.ts";

/** How long a sender told 503 is asked to wait, in seconds. */
export const retryAfterSeconds = "1";

const decodeMethod = Schema.decodeUnknownOption(HttpMethod);

const noEnvironment = "No environment has this address";

const refuse = (
  status: number,
  error: string,
  headers: Record<string, string> = {},
) => HttpServerResponse.json({ error }, { status, headers });

export const make = <R>(options: {
  /** The environment an address names, if it names one. */
  readonly environmentAt: (
    address: string,
  ) => Effect.Effect<Option.Option<EnvironmentId>, PersistenceError, R>;
  /** Stores the request in its environment, answering once it is kept. */
  readonly receive: (
    input: IncomingRequest,
  ) => Effect.Effect<
    Received,
    | PayloadTooLarge
    | EnvironmentPaused
    | EnvironmentGone
    | PersistenceError
    | EnvironmentUnreachable,
    R
  >;
  /**
   * Forgets what is remembered of an address whose environment turned out
   * to be gone, so the next webhook to it asks the directory again.
   */
  readonly forget: (address: string) => Effect.Effect<void, never, R>;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://ingest");

    const route = IngestRoute.parse(url.pathname);
    if (Option.isNone(route)) {
      return yield* refuse(404, "Not an ingest URL");
    }
    const method = decodeMethod(request.method);
    if (Option.isNone(method)) {
      return yield* refuse(405, `Method ${request.method} is not accepted`);
    }
    // Refuse an oversized body from its declared length, before reading
    // it. The use case checks the real size again.
    const declaredLength = Number(request.headers["content-length"] ?? 0);
    if (declaredLength > maxBodyBytes) {
      return yield* refuse(413, `Body exceeds ${maxBodyBytes} bytes`);
    }

    const environmentId = yield* options.environmentAt(route.value.address);
    if (Option.isNone(environmentId)) {
      return yield* refuse(404, noEnvironment);
    }

    const body = new Uint8Array(yield* request.arrayBuffer);
    return yield* options
      .receive({
        environmentId: environmentId.value,
        method: method.value,
        path: route.value.path,
        query: url.search.slice(1),
        headers: { ...request.headers },
        body,
      })
      .pipe(
        Effect.flatMap((received) =>
          HttpServerResponse.json({
            id: received.request.id,
            deliveries: received.deliveries,
          }),
        ),
        // The directory no longer has it, but this isolate remembered the
        // address: forget it, and answer as for an address nobody has.
        Effect.catchTag("EnvironmentGone", () =>
          options
            .forget(route.value.address)
            .pipe(Effect.andThen(refuse(404, noEnvironment))),
        ),
      );
  }).pipe(
    Effect.catchTag("EnvironmentPaused", () =>
      refuse(403, "This environment is suspended"),
    ),
    Effect.catchTag("PayloadTooLarge", (error) =>
      refuse(413, `Body exceeds ${error.limit} bytes`),
    ),
    // Anything else means the webhook was not stored: the directory or the
    // object could not be reached, after the control database's own
    // retries, or something here broke. A defect is answered the same way
    // as a failure, not with the runtime's bare 500: either way the sender
    // must deliver it again, and 503 says so, and when.
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logError("request not stored", cause).pipe(
            Effect.andThen(
              refuse(503, "Could not store the request", {
                "retry-after": retryAfterSeconds,
              }),
            ),
          ),
    ),
  );
