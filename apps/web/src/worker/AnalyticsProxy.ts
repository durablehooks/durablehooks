/**
 * The dashboard's product analytics, passed on to PostHog from this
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
 * - At most `maxBody` bytes, and at most `timeout` waiting for PostHog.
 *
 * And what comes back is PostHog's status and body, with this origin's own
 * headers and nothing of PostHog's: never a cookie set on this origin.
 *
 * Each request makes its own call. Nothing is shared between requests, so
 * none waits on another's (AGENTS.md, "A request never waits on work
 * another request started").
 */
import { Duration, Effect } from "effect";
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

/** The headers a reply from PostHog is given: this origin's, and its type. */
export const replyHeaders = (
  contentType: string | null,
): Readonly<Record<string, string>> => ({
  ...Security.base,
  "cache-control": "no-store",
  ...(contentType === null ? {} : { "content-type": contentType }),
});

/** The answer when PostHog could not be reached in time. */
export const unavailable: Reply = {
  status: 503,
  headers: {
    ...Security.base,
    "cache-control": "no-store",
    "retry-after": "5",
  },
  body: null,
};

/**
 * Passes one request on, as `plan` says, and answers with what PostHog
 * said. Never fails: a refusal, a body too large, or PostHog unreachable
 * or slow are all answers.
 */
export const pass = Effect.fn("AnalyticsProxy.pass")(function* (
  host: string,
  request: {
    readonly method: string;
    readonly path: string;
    readonly search: string;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly body: Effect.Effect<ArrayBuffer, unknown>;
  },
) {
  const decided = plan(host, request);
  if (decided._tag === "Refuse") {
    return decided.reply;
  }
  return yield* Effect.gen(function* () {
    const body = yield* request.body;
    if (body.byteLength > maxBody) {
      return (refuse(413) as Extract<Plan, { _tag: "Refuse" }>).reply;
    }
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
    const text = yield* Effect.tryPromise(() => response.text());
    return {
      status: response.status,
      headers: replyHeaders(response.headers.get("content-type")),
      // An answer with no body (a 204) is given none: a response with
      // such a status and a body, even an empty one, cannot be made.
      body: text === "" ? null : text,
    } satisfies Reply;
  }).pipe(
    Effect.timeout(timeout),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("analytics could not be passed on", error),
        unavailable,
      ),
    ),
  );
});
