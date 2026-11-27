/**
 * Sends one delivery to its destination and reports what came of it.
 *
 * It never fails. Every way a send can go wrong is an outcome to record: the
 * destination answering with an error, not answering in time, or not being
 * reachable at all. Deciding what an outcome means for the delivery is the
 * delivery context's job, not this adapter's.
 */
import type { DispatchJob } from "@durablehooks/delivery/application/Deliveries";
import {
  type AttemptOutcome,
  maxResponseExcerptBytes,
  Responded,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import { Clock, DateTime, Duration, Effect, Option, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

/** How long a destination has to answer before the attempt is given up. */
export const defaultTimeout = Duration.seconds(30);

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

export const send = Effect.fn("HttpSender.send")(function* (
  job: DispatchJob,
  options?: { readonly timeout?: Duration.Duration },
) {
  const timeout = options?.timeout ?? defaultTimeout;
  yield* Effect.annotateCurrentSpan({
    "durablehooks.delivery.id": job.deliveryId,
    "durablehooks.request.id": job.requestId,
    "http.request.method": job.method,
    "url.full": job.url,
  });
  const startedAt = yield* DateTime.now;
  const startedMillis = yield* Clock.currentTimeMillis;

  const outcome: AttemptOutcome = yield* Effect.gen(function* () {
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

  const durationMillis = (yield* Clock.currentTimeMillis) - startedMillis;
  yield* Effect.annotateCurrentSpan({
    "durablehooks.attempt.outcome": outcome._tag,
    ...(outcome._tag === "Responded"
      ? { "http.response.status_code": outcome.status }
      : {}),
  });
  return { startedAt, durationMillis, outcome } satisfies Sent;
});
