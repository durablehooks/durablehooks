/**
 * What the ingest Worker answers a sender, given where an address leads and
 * a way to store a request in an environment. The Worker only wires those
 * two to the directory and the objects; the answers are decided here, so
 * they are tested without either.
 *
 * A sender that gets a 200 can rely on the webhook being kept. Any other
 * answer but 401 tells it to send again: 404 and 405 and 413 for a request
 * that will never be kept as it is, 503 with `Retry-After` for one that
 * was not stored this time, whether a store failed, something broke, or
 * the secrets a signature is checked with could not be read (that is no
 * verdict at all).
 *
 * A webhook whose source verifies (docs/signatures.md) is answered by its
 * verdict. Verified, or failed under `report`, it is a 200 as any other. A
 * held one, failed under `enforce`, is a 401: it is stored, and given no
 * delivery. Its answer names the request and says nothing of why it
 * failed: the reason is read through the API, by someone who may, and
 * telling a forger which check it failed would help it. A sender may send
 * it again by itself; ingest does not deduplicate, and each is kept.
 *
 * While its workspace's terms refuse webhooks (docs/billing.md, "Where it
 * is decided": past Free's allowance), a webhook is answered 429 and kept
 * nowhere, with `Retry-After` until the refusal ends, at most a day, so a
 * sender that retries delivers once it has. While they refuse held
 * webhooks, one its verdict would hold is answered 401 as a held one is,
 * and not kept: there is no request to name.
 *
 * An environment an operator suspended is answered 403 and keeps nothing:
 * a sender that tries again later delivers once it is resumed. One that was
 * deleted is answered as an address nobody has: the directory can still
 * have named it a moment before, or, with sign-in off, the address is its
 * identifier.
 */
import { HttpMethod } from "@durablehooks/delivery/domain/HttpMethod";
import { maxBodyBytes } from "@durablehooks/delivery/domain/ReceivedRequest";
import type {
  IncomingRequest,
  Received,
} from "@durablehooks/delivery/application/Requests";
import type { ReceiveError } from "@durablehooks/environment/EnvironmentClient";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Cause, Clock, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as IngestRoute from "./IngestRoute.ts";

/** How long a sender told 503 is asked to wait, in seconds. */
export const retryAfterSeconds = "1";

const decodeMethod = Schema.decodeUnknownOption(HttpMethod);

const noEnvironment = "No environment has this address";

/** What a held webhook's sender is told: the same, whatever the reason. */
export const heldMessage =
  "The webhook failed verification: it was stored and will not be delivered";

/** What a sender is told of a held webhook not kept: as fixed. */
export const heldNotKeptMessage =
  "The webhook failed verification: it was not stored and will not be delivered";

/** The longest a refused sender is told to wait: a day, in seconds. */
export const maxRetryAfterSeconds = 86_400;

/**
 * How long a sender refused until `until` (epoch milliseconds) is told
 * to wait at `now`: whole seconds, at least one, at most a day.
 */
export const refusedFor = (until: number, now: number) =>
  Math.min(maxRetryAfterSeconds, Math.max(1, Math.ceil((until - now) / 1000)));

/** What a refused sender is told, in the API's voice. */
export const allowanceMessage = (until: number) =>
  `Allowance reached: webhooks are refused until ${new Date(until).toISOString()}. Send it again then, or upgrade the plan.`;

const refuse = (
  status: number,
  error: string,
  headers: Record<string, string> = {},
) => HttpServerResponse.json({ error }, { status, headers });

export const make = <R>(options: {
  /** A kept URL is permanently bound by environment ID, never by a reusable slug. */
  readonly kept?: {
    readonly environmentId: EnvironmentId;
    readonly source: string;
  };
  /** The environment an address names, if it names one. */
  readonly environmentAt: (
    address: string,
  ) => Effect.Effect<Option.Option<EnvironmentId>, PersistenceError, R>;
  /** Stores the request in its environment, answering once it is kept. */
  readonly receive: (
    input: IncomingRequest,
  ) => Effect.Effect<Received, ReceiveError, R>;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://ingest");

    const route = options.kept
      ? Option.some({ address: "", path: "/" + options.kept.source })
      : IngestRoute.parse(url.pathname);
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

    const environmentId = options.kept
      ? Option.some(options.kept.environmentId)
      : yield* options.environmentAt(route.value.address);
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
          received.held
            ? HttpServerResponse.json(
                { id: received.request.id, error: heldMessage },
                { status: 401 },
              )
            : HttpServerResponse.json({
                id: received.request.id,
                deliveries: received.deliveries,
              }),
        ),
        // Deleted since the directory was asked, or never in it: answer as
        // for an address nobody has.
        Effect.catchTag("EnvironmentGone", () => refuse(404, noEnvironment)),
      );
  }).pipe(
    Effect.catchTag("EnvironmentPaused", () =>
      refuse(403, "This environment is suspended"),
    ),
    Effect.catchTag("PayloadTooLarge", (error) =>
      refuse(413, `Body exceeds ${error.limit} bytes`),
    ),
    Effect.catchTag("AllowanceReached", ({ until }) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        refuse(429, allowanceMessage(until), {
          "retry-after": String(refusedFor(until, now)),
        }),
      ),
    ),
    Effect.catchTag("HeldNotKept", () => refuse(401, heldNotKeptMessage)),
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
              refuse(503, "Request not stored. Send it again.", {
                "retry-after": retryAfterSeconds,
              }),
            ),
          ),
    ),
  );
