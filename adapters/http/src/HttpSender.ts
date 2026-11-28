/**
 * Sends one delivery to its destination and reports what came of it.
 *
 * It never fails. Every way a send can go wrong is an outcome to record: the
 * destination answering with an error, not answering in time, or not being
 * reachable at all. Deciding what an outcome means for the delivery is the
 * delivery context's job, not this adapter's.
 *
 * Before anything goes on the wire the URL is checked against the stack's
 * destination policy, which a caller must pass: a refused URL is reported as
 * unreachable, with the reason, and nothing is sent. The check is here as
 * well as where routing is applied because routing stored before a stack was
 * restricted is not checked again.
 *
 * A redirect is never followed, under any policy: a 3xx is the destination's
 * answer, recorded with its status, and fails the delivery as any answer
 * other than a 2xx does. Following it would let a public URL send the
 * request on to an address the policy refuses, and the policy sees only the
 * first URL. It is the same on a local stack on purpose, so a destination
 * that works locally does not start failing when it is hosted.
 */
import type { DispatchJob } from "@durablehooks/delivery/application/Deliveries";
import {
  type AttemptOutcome,
  maxResponseExcerptBytes,
  Responded,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import {
  type DestinationPolicy,
  describe,
  refusalFor,
} from "@durablehooks/routing/domain/DestinationPolicy";
import { Clock, DateTime, Duration, Effect, Option, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

/** One send, as a dispatcher reports it. */
export interface Sent {
  readonly startedAt: DateTime.Utc;
  readonly durationMillis: number;
  readonly outcome: AttemptOutcome;
}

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

/** The start of a response body, up to the excerpt limit, without reading the rest. */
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
    );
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

/** What `fetch` is told for every send: hand back a redirect, never follow it. */
const noRedirects: RequestInit = { redirect: "manual" };

/** Puts the request on the wire and turns whatever comes of it into an outcome. */
const deliver = (job: DispatchJob, timeout: Duration.Duration) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(request(job));
    // A body that breaks off part-way still came with a status: keep the
    // answer and whatever of the body arrived.
    const bodyExcerpt = yield* excerptOf(response.stream).pipe(
      Effect.catch(() => Effect.succeed(new Uint8Array())),
    );
    return new Responded({
      status: response.status,
      contentType: response.headers["content-type"] ?? null,
      bodyExcerpt,
    });
  }).pipe(
    Effect.scoped,
    Effect.provideService(FetchHttpClient.RequestInit, noRedirects),
    Effect.timeoutOption(timeout),
    Effect.map(
      Option.getOrElse(
        (): AttemptOutcome =>
          new TimedOut({ afterMillis: Duration.toMillis(timeout) }),
      ),
    ),
    Effect.catch((error) =>
      Effect.succeed<AttemptOutcome>(
        new Unreachable({ reason: error.message }),
      ),
    ),
  );

/**
 * Sends a delivery's request, if the policy lets it be sent to. The
 * destination has as long to answer as the job says, which is the timeout
 * the delivery was created with.
 */
export const send = Effect.fn("HttpSender.send")(function* (
  job: DispatchJob,
  policy: DestinationPolicy,
) {
  const timeout = Duration.seconds(job.timeoutSeconds);
  yield* Effect.annotateCurrentSpan({
    "durablehooks.delivery.id": job.deliveryId,
    "durablehooks.request.id": job.requestId,
    "http.request.method": job.method,
    "url.full": job.url,
  });
  const startedAt = yield* DateTime.now;
  const startedMillis = yield* Clock.currentTimeMillis;

  const refusal = refusalFor(policy, job.url);
  const outcome: AttemptOutcome = Option.isSome(refusal)
    ? new Unreachable({ reason: describe(refusal.value) })
    : yield* deliver(job, timeout);

  const durationMillis = (yield* Clock.currentTimeMillis) - startedMillis;
  yield* Effect.annotateCurrentSpan({
    "durablehooks.attempt.outcome": outcome._tag,
    ...(outcome._tag === "Responded"
      ? { "http.response.status_code": outcome.status }
      : {}),
  });
  return { startedAt, durationMillis, outcome } satisfies Sent;
});
