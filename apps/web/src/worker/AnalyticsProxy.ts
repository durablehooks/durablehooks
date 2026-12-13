/**
 * The site and dashboard's optional product analytics, passed on to PostHog from this
 * origin (`../Analytics.ts`).
 *
 * The dashboard's content security policy lets its script connect to its
 * own origin only, so the PostHog SDK it carries sends to a path here, and
 * this passes each request on to PostHog's ingest host. It exists only
 * when a project's token is set; otherwise `WebWorker.ts` answers the path
 * as any unknown one.
 *
 * What is passed on is decided here, as plain data, so it is tested
 * without a Worker:
 *
 * - Only `POST`, the one method the SDK sends events with, and only to the
 *   ingest paths, so the path is no way into the rest of PostHog's API.
 * - Only the body and the headers that describe it. The session cookie
 *   belongs to this origin and the browser sends it here with every
 *   request; it, `Authorization`, and anything that says who the caller is
 *   or where they are (their address included) never leave.
 * - At most `maxBody` bytes, refused by the length declared before any
 *   is read, and again while reading, which stops at the limit; and at
 *   most `timeout` waiting for PostHog.
 *
 * And what comes back is a status and nothing else: this origin's own
 * headers, no body, and nothing of PostHog's, so never a cookie set on
 * this origin and never PostHog's content served from it.
 *
 * Each request makes its own call. Nothing is shared between requests, so
 * none waits on another's (docs/pitfalls.md, "A request never waits on work
 * another request started").
 */
import { Duration, Effect, Schema, Stream } from "effect";
import * as Analytics from "../Analytics.ts";
import * as Security from "./Security.ts";
import type { Reply } from "./Site.ts";

/** The most a request may carry: far more than a batch of events. */
export const maxBody = 1024 * 1024;

/** How long PostHog has to answer before the caller is told to try later. */
export const timeout = Duration.seconds(10);

/** The request headers passed on: what describes the body, and no more. */
export const passedHeaders = ["content-type", "content-encoding"];

/** Whether a request for this path is the proxy's. */
export const isProxied = (path: string): boolean =>
  path === Analytics.path || path.startsWith(`${Analytics.path}/`);

/** What to do with a request: refuse it, or pass it on as described. */
export type Plan =
  | { readonly _tag: "Refuse"; readonly reply: Reply }
  | {
      readonly _tag: "Pass";
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

const refuse = (
  status: number,
  headers: Readonly<Record<string, string>> = {},
): Plan => ({
  _tag: "Refuse",
  reply: {
    status,
    headers: { ...Security.base, "cache-control": "no-store", ...headers },
    body: null,
  },
});

/**
 * Decides what becomes of a request under the proxy's path: where it goes
 * on PostHog's `host`, with which headers, or why it does not.
 */
export const plan = (
  host: string,
  request: {
    readonly method: string;
    /** The path, under `Analytics.path`. */
    readonly path: string;
    /** The search, with its `?`, or empty. */
    readonly search: string;
    readonly headers: Readonly<Record<string, string | undefined>>;
  },
): Plan => {
  const rest = request.path.slice(Analytics.path.length);
  if (!Analytics.ingestPaths.includes(rest)) {
    return refuse(404);
  }
  if (request.method !== "POST") {
    return refuse(405, { allow: "POST" });
  }
  const length = Number(request.headers["content-length"] ?? "0");
  if (!Number.isFinite(length) || length > maxBody) {
    return refuse(413);
  }
  const headers: Record<string, string> = {};
  for (const name of passedHeaders) {
    const value = request.headers[name];
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  return {
    _tag: "Pass",
    url: `${host.replace(/\/+$/, "")}${rest}${request.search}`,
    headers,
  };
};

/** The headers of every answer the proxy gives: this origin's own. */
export const replyHeaders: Readonly<Record<string, string>> = {
  ...Security.base,
  "cache-control": "no-store",
};

/**
 * The status the caller is given for PostHog's: accepted, refused as
 * PostHog refused it (the SDK slows down on a 429, and drops what a 400
 * names), or failed. Nothing else of PostHog's answer is passed back.
 */
export const statusFor = (upstream: number): number =>
  upstream >= 200 && upstream < 300
    ? 200
    : upstream >= 400 && upstream < 600
      ? upstream
      : 502;

/** The answer when PostHog could not be reached in time. */
export const unavailable: Reply = {
  status: 503,
  headers: { ...replyHeaders, "retry-after": "5" },
  body: null,
};

/** A body that went past `maxBody` while it was read. */
class BodyTooLarge extends Schema.TaggedError<BodyTooLarge>()(
  "BodyTooLarge",
  {},
) {}

/**
 * Reads a body, and stops at the first chunk that takes it past `maxBody`:
 * the rest is never read, so a caller that declared no length, or a false
 * one, cannot have this Worker hold more than the limit and a chunk.
 */
const readBounded = (body: Stream.Stream<Uint8Array, unknown>) =>
  Stream.runFoldEffect(
    body,
    () => ({ chunks: [] as Array<Uint8Array>, size: 0 }),
    (read, chunk) => {
      const size = read.size + chunk.byteLength;
      if (size > maxBody) {
        return Effect.fail(new BodyTooLarge());
      }
      read.chunks.push(chunk);
      return Effect.succeed({ chunks: read.chunks, size });
    },
  ).pipe(
    Effect.map(({ chunks, size }) => {
      const whole = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) {
        whole.set(chunk, at);
        at += chunk.byteLength;
      }
      return whole;
    }),
  );

/**
 * Passes one request on, as `plan` says, and answers with how PostHog took
 * it. Never fails: a refusal, a body too large, or PostHog unreachable
 * or slow are all answers.
 *
 * The answer is this origin's own: a status (`statusFor`) and no body.
 * PostHog's body and its type are never served from the dashboard's
 * origin, where a document would be a page of ours; the SDK reads only
 * the status.
 */
export const pass = Effect.fn("AnalyticsProxy.pass")(function* (
  host: string,
  request: {
    readonly method: string;
    readonly path: string;
    readonly search: string;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly body: Stream.Stream<Uint8Array, unknown>;
  },
) {
  const decided = plan(host, request);
  if (decided._tag === "Refuse") {
    return decided.reply;
  }
  return yield* Effect.gen(function* () {
    const body = yield* readBounded(request.body);
    const response = yield* Effect.tryPromise((signal) =>
      fetch(decided.url, {
        method: "POST",
        headers: decided.headers,
        body,
        signal,
        // Never follow PostHog elsewhere with what was sent.
        redirect: "manual",
      }),
    );
    // Unread: nothing of it is passed back.
    yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());
    return {
      status: statusFor(response.status),
      headers: replyHeaders,
      body: null,
    } satisfies Reply;
  }).pipe(
    Effect.timeout(timeout),
    Effect.catchIf(
      (error): error is BodyTooLarge => error instanceof BodyTooLarge,
      () =>
        Effect.succeed({
          status: 413,
          headers: replyHeaders,
          body: null,
        } satisfies Reply),
    ),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("analytics could not be passed on", error),
        unavailable,
      ),
    ),
  );
});
