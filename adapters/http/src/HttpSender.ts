/**
 * Sends one delivery to its destination and reports what came of it.
 *
 * It never fails. Every way a send can go wrong is an outcome to record: the
 * destination answering with an error, not answering in time, or not being
 * reachable at all. Deciding what an outcome means for the delivery is the
 * delivery context's job, not this adapter's.
 *
 * How a send behaves is decided here and not by the host: the dispatcher
 * Worker and `dh listen` both provide a plain `FetchHttpClient.layer`, and
 * must classify an outcome exactly alike. Both keep the same of a
 * response: its status, the start of its body, and its headers, bounded
 * (`keptHeaders`), a cookie it sets by name only.
 */
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import {
  type AttemptOutcome,
  keptHeaders,
  maxResponseExcerptBytes,
  Responded,
  ResponseStatus,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
} from "effect/http";

/** One send, as a dispatcher reports it. */
export interface Sent {
  readonly startedAt: DateTime.Utc;
  readonly durationMillis: number;
  readonly outcome: AttemptOutcome;
}

/**
 * How long the start of a body is waited for once the destination has
 * answered. The answer is what the attempt is about, and it is in; the
 * excerpt is only for a person to read, so whatever arrived by then is
 * kept and the rest is not waited for.
 */
export const excerptWait = Duration.seconds(1);

const isResponseStatus = Schema.is(ResponseStatus);

/** Methods that carry no body: `fetch` refuses one on them. */
const bodiless = new Set(["GET", "HEAD"]);

const request = (job: DispatchJob) => {
  const base = HttpClientRequest.make(job.method)(job.url);
  // The body first, then the headers, so the sender's own `content-type`
  // replaces the default one a byte body is given.
  return (
    bodiless.has(job.method)
      ? base
      : HttpClientRequest.bodyUint8Array(base, job.body)
  ).pipe(HttpClientRequest.setHeaders(job.headers));
};

/**
 * The start of a response body, up to the excerpt limit, without reading
 * the rest. A body that stalls or breaks off part-way gives what arrived
 * before it did.
 */
const excerptOf = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) =>
  Effect.gen(function* () {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    yield* Stream.runForEachWhile(stream, (chunk) =>
      Effect.sync(() => {
        chunks.push(chunk);
        size += chunk.byteLength;
        return size < maxResponseExcerptBytes;
      }),
    ).pipe(Effect.timeoutOption(excerptWait), Effect.ignore);
    const excerpt = new Uint8Array(Math.min(size, maxResponseExcerptBytes));
    let offset = 0;
    for (const chunk of chunks) {
      const room = excerpt.byteLength - offset;
      if (room <= 0) break;
      excerpt.set(chunk.subarray(0, room), offset);
      offset += Math.min(chunk.byteLength, room);
    }
    return excerpt;
  });

/**
 * Runtime messages can contain the entire URL and arbitrary nested prose.
 * Only use known codes, including Node fetch's nested socket error.
 */
const unreachableReason = (error: HttpClientError.HttpClientError): string => {
  if (error.reason._tag === "InvalidUrlError")
    return "Invalid destination URL.";
  let cause: unknown = error.cause;
  for (let depth = 0; depth < 5 && cause != null; depth++) {
    if (Predicate.hasProperty(cause, "code")) {
      switch (cause.code) {
        case "ECONNREFUSED":
          return "Connection refused. Check the destination port and that the server is running.";
        case "ENOTFOUND":
        case "EAI_AGAIN":
          return "Could not resolve the destination hostname.";
        case "ECONNRESET":
        case "EPIPE":
        case "UND_ERR_SOCKET":
        case "ConnectionClosed":
          return "The connection closed before the destination answered.";
        case "ETIMEDOUT":
        case "UND_ERR_CONNECT_TIMEOUT":
          return "Connecting to the destination timed out.";
        case "CERT_HAS_EXPIRED":
        case "DEPTH_ZERO_SELF_SIGNED_CERT":
        case "ERR_TLS_CERT_ALTNAME_INVALID":
          return "Could not verify the destination TLS certificate.";
      }
    }
    cause = Predicate.hasProperty(cause, "cause") ? cause.cause : undefined;
  }
  return "Could not reach the destination. Check the URL and server.";
};

/**
 * Sends a delivery's request. The destination has as long to answer as the
 * job says, which is the timeout the delivery was created with.
 *
 * A redirect is not followed. A webhook is a POST with a body, and fetch
 * follows a 301 or 302 with a GET and none, so the request a destination
 * redirects to is never the one the sender made, and its 200 would record
 * a delivery that was not made. A redirect is an answer like any other: a
 * status that is not 2xx, so the attempt fails.
 */
export const send = Effect.fn("HttpSender.send")(function* (job: DispatchJob) {
  const timeout = Duration.seconds(job.timeoutSeconds);
  yield* Effect.annotateCurrentSpan({
    "durablehooks.delivery.id": job.deliveryId,
    "durablehooks.request.id": job.requestId,
    "http.request.method": job.method,
  });
  const startedAt = yield* DateTime.now;
  const startedMillis = yield* Clock.currentTimeMillis;
  const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);

  const outcome: AttemptOutcome = yield* Effect.gen(function* () {
    // Only the answer is timed against the destination's timeout: once the
    // status is in, the attempt is a response, however its body goes.
    const answered = yield* HttpClient.execute(request(job)).pipe(
      Effect.timeoutOption(timeout),
    );
    if (Option.isNone(answered)) {
      return new TimedOut({ afterMillis: Duration.toMillis(timeout) });
    }
    const response = answered.value;
    // Never seen from a real server, but this must not fail: a status
    // outside HTTP's range is no answer at all.
    const status: number = response.status;
    if (!isResponseStatus(status)) {
      return new Unreachable({
        reason: `The destination answered with status ${String(status)}, which is not an HTTP status.`,
      });
    }
    return new Responded({
      status,
      contentType: response.headers["content-type"] ?? null,
      bodyExcerpt: yield* excerptOf(response.stream),
      // As far as an attempt keeps them (`keptHeaders`): a destination
      // chooses what it answers with.
      headers: keptHeaders(Object.entries(response.headers)),
    });
  }).pipe(
    Effect.scoped,
    Effect.provideService(FetchHttpClient.RequestInit, {
      ...Option.getOrElse(init, () => ({})),
      redirect: "manual",
    }),
    Effect.catch((error) =>
      Effect.succeed<AttemptOutcome>(
        new Unreachable({ reason: unreachableReason(error) }),
      ),
    ),
  );

  // The wall clock can step back while a request is in flight. An attempt
  // never took less than no time.
  const durationMillis = Math.max(
    0,
    (yield* Clock.currentTimeMillis) - startedMillis,
  );
  yield* Effect.annotateCurrentSpan({
    "durablehooks.attempt.outcome": outcome._tag,
    ...(outcome._tag === "Responded"
      ? { "http.response.status_code": outcome.status }
      : {}),
  });
  return { startedAt, durationMillis, outcome } satisfies Sent;
});
