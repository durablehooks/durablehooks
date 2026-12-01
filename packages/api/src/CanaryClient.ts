/**
 * The canary, as the service's own Workers read it: where it is, with what
 * token, and what each way of failing to read it is called in the control
 * plane's contract (`CanaryGroup` in `AdminApi.ts`).
 *
 * A canary is a customer of the hosted service that knows what it sent
 * (`Canary.ts`). It is deployed on its own, in another account, so the
 * browser never reaches it: the admin Worker asks it, server-side, each
 * time an operator opens a Canary screen, and passes on what it says. The
 * control plane's content security policy stays as it is, and the report
 * stays behind operators' sign-in. The notifier Worker asks it every five
 * minutes too, to say in Slack when the canary itself has stopped
 * (docs/notices.md).
 *
 * It is here, beside the contract it is a client of, because two Workers
 * read it and apps do not import each other; and not in an adapter, which
 * may not import an API contract. It is a client like any other: it
 * imports only `effect` and this package, never anything of a server.
 *
 * - **Settings.** Two, both optional, read in the Worker's outer Effect so
 *   Alchemy binds them: `DURABLEHOOKS_CANARY_URL`, the canary's origin, and
 *   `DURABLEHOOKS_CANARY_TOKEN`, the bearer token it was deployed with. An
 *   empty value is unset, as GitHub passes an unset variable. Both or
 *   neither: one alone stops the stack when it is planned, and so does a
 *   URL that is not `https`, deployed or not: the token goes with every
 *   request. Plain `http` only to this machine (`localhost`, `127.0.0.1`),
 *   for `alchemy dev` and the tests. Neither is no canary, which is not an
 *   error: the report is `null`, and the events are `CanaryNotConfigured`.
 * - **Nothing of the operator's.** The canary is called by a client derived
 *   from `CanaryApi`, with the token and nothing else: no cookie, no header
 *   of the request that asked, and no trace context, since the canary is
 *   deployed apart and is not part of our traces.
 * - **Bounded.** Each call has 10 seconds, its answer read and decoded
 *   included. The body is read inside the call, so the timeout interrupts
 *   a body that never ends too, and the client aborts its request then.
 * - **Failing.** No answer, a timeout, a 5xx: `unreachable`. A 401:
 *   `refused`. Anything else it says that is not in the contract, or does
 *   not decode: `unreadable`. The canary's own `CanaryEventNotFound` is
 *   passed on as it is. Each message is a sentence an operator can act on,
 *   and none carries the token, the canary's answer or its address.
 */
import {
  CanaryApi,
  type CanaryEventId,
  CanaryEventNotFound,
  type CanaryEventPage,
  type CanaryEvent,
  type CanaryVerdict,
} from "./Canary.ts";
import {
  CanaryNotConfigured,
  CanaryReading,
  CanaryUnreadable,
} from "./AdminApi.ts";
import {
  Config,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Result,
} from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

/** The names the two settings are read under, here and in CI. */
export const urlName = "DURABLEHOOKS_CANARY_URL";
export const tokenName = "DURABLEHOOKS_CANARY_TOKEN";

/** How long the canary has to answer one call, body included. */
export const timeout = Duration.seconds(10);

/** Where the canary is, and the token it takes. */
export interface Settings {
  /** An origin: scheme, host and port, no path. */
  readonly url: string;
  readonly token: Redacted.Redacted<string>;
}

/**
 * The settings from what the stack was given: `None` for neither, or the
 * reason they cannot be used. Only `https` will do, but to this machine,
 * whether the stack is deployed or not: a stack under `alchemy dev` can be
 * pointed at another host too, and the token would cross the network in
 * the clear.
 */
export const settingsOf = (given: {
  readonly url: Option.Option<string>;
  readonly token: Option.Option<Redacted.Redacted<string>>;
}): Result.Result<Option.Option<Settings>, string> => {
  const url = Option.filter(
    Option.map(given.url, (url) => url.trim()),
    (url) => url !== "",
  );
  const token = Option.filter(
    given.token,
    (token) => Redacted.value(token).trim() !== "",
  );
  if (Option.isNone(url) && Option.isNone(token)) {
    return Result.succeed(Option.none());
  }
  if (Option.isNone(token)) {
    return Result.fail(
      `${urlName} is set and ${tokenName} is not. Set both to read a canary, or neither.`,
    );
  }
  if (Option.isNone(url)) {
    return Result.fail(
      `${tokenName} is set and ${urlName} is not. Set both to read a canary, or neither.`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url.value);
  } catch {
    return Result.fail(
      `${urlName} is not an address. Give the canary's origin, such as https://canary.example.com.`,
    );
  }
  if (
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return Result.fail(
      `${urlName} must be an origin alone, with no path, query or credentials, such as https://canary.example.com.`,
    );
  }
  const local =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) {
    return Result.fail(
      `${urlName} must be https://, or http:// only to localhost or 127.0.0.1: the token is sent with every request.`,
    );
  }
  return Result.succeed(
    Option.some({ url: parsed.origin, token: token.value }),
  );
};

/**
 * The two settings as the Worker's outer Effect reads them, so Alchemy
 * binds them to it. Every `Config` read there is bound as a secret
 * (`secret_text`), whatever its constructor; the token is also read as
 * `Redacted`, so it stays one while the Worker runs. Settings that cannot
 * be used stop the stack when it is planned, with the reason.
 */
export const settings = Effect.gen(function* () {
  const url = yield* Config.option(Config.String(urlName));
  const token = yield* Config.option(Config.Redacted(tokenName));
  const read = settingsOf({ url, token });
  if (Result.isFailure(read)) {
    return yield* Effect.die(new Error(read.failure));
  }
  return read.success;
});

/** What the canary is asked for a page of events. */
export interface EventsQuery {
  readonly limit?: number | undefined;
  readonly before?: CanaryEventId | undefined;
  readonly scenario?: string | undefined;
  readonly verdict?: CanaryVerdict | undefined;
}

const notConfigured = new CanaryNotConfigured({
  message: `This deployment has no canary to read: ${urlName} is not set.`,
});

const unreachable = (message: string) =>
  new CanaryUnreadable({ reason: "unreachable", message });

const timedOut = unreachable(
  `The canary did not answer within ${Duration.toSeconds(timeout)} seconds. Try again; if it keeps happening, check that the canary is running.`,
);

/**
 * A failure of the client, as the contract says it. Only the status and
 * the kind of failure are kept: never the canary's answer.
 */
const unreadableOf = (error: unknown): CanaryUnreadable => {
  if (HttpClientError.isHttpClientError(error)) {
    const response = error.response;
    if (response === undefined) {
      return error.reason._tag === "TransportError"
        ? unreachable(
            "The canary could not be reached. Try again; if it keeps happening, check that it is running at the address this deployment was given.",
          )
        : new CanaryUnreadable({
            reason: "unreadable",
            message:
              "The request to the canary could not be made. Check the address this deployment was given.",
          });
    }
    return statusOf(response.status);
  }
  if (Predicate.isTagged(error, "CanaryUnauthorized")) {
    return statusOf(401);
  }
  if (Predicate.isTagged(error, "CanaryUnavailable")) {
    return statusOf(503);
  }
  return new CanaryUnreadable({
    reason: "unreadable",
    message:
      "The canary's answer is not one this control plane can read. The two are deployed apart: deploy the one that is behind.",
  });
};

const statusOf = (status: number): CanaryUnreadable =>
  status === 401
    ? new CanaryUnreadable({
        reason: "refused",
        message: `The canary refused this deployment's token. Set ${tokenName} to the token the canary was deployed with, and deploy again.`,
      })
    : status >= 500
      ? unreachable(
          `The canary answered with an error (${status}). Try again in a minute; if it keeps happening, look at the canary's own logs.`,
        )
      : new CanaryUnreadable({
          reason: "unreadable",
          message: `The canary answered with status ${status}, which this control plane does not expect. The two are deployed apart: deploy the one that is behind.`,
        });

/** The canary, read for the control plane and the notifier. */
export class Canary extends Context.Service<
  Canary,
  {
    /** The report, or `null` when the deployment has no canary. */
    readonly report: Effect.Effect<CanaryReading, CanaryUnreadable>;
    /** A page of events, newest first. */
    readonly events: (
      query: EventsQuery,
    ) => Effect.Effect<CanaryEventPage, CanaryNotConfigured | CanaryUnreadable>;
    /** One event, with every step of its check. */
    readonly event: (
      eventId: CanaryEventId,
    ) => Effect.Effect<
      CanaryEvent,
      CanaryEventNotFound | CanaryNotConfigured | CanaryUnreadable
    >;
  }
>()("@durablehooks/api/CanaryClient") {
  /**
   * Reads the canary these settings name, through the `HttpClient` given:
   * the platform's `fetch` in the Worker, a fake in the tests.
   */
  static readonly layer = (
    settings: Option.Option<Settings>,
  ): Layer.Layer<Canary, never, HttpClient.HttpClient> =>
    Layer.effect(
      Canary,
      Effect.gen(function* () {
        if (Option.isNone(settings)) {
          return Canary.of({
            report: Effect.succeed(new CanaryReading({ report: null })),
            events: () => Effect.fail(notConfigured),
            event: () => Effect.fail(notConfigured),
          });
        }
        const { url, token } = settings.value;
        const client = yield* HttpApiClient.make(CanaryApi, {
          baseUrl: url,
          // A request of the client's own, with the token and nothing else.
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(token),
          ),
        });

        /** One call, bounded, its failures said as the contract says them. */
        const bounded = <A, E>(
          call: Effect.Effect<A, E>,
        ): Effect.Effect<
          A,
          CanaryUnreadable | Extract<E, CanaryEventNotFound>
        > =>
          call.pipe(
            // The canary is someone else's: it is sent no trace context.
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () => Effect.fail(timedOut),
            }),
            Effect.mapError(
              (error): CanaryUnreadable | Extract<E, CanaryEventNotFound> =>
                error instanceof CanaryUnreadable
                  ? error
                  : error instanceof CanaryEventNotFound
                    ? (error as Extract<E, CanaryEventNotFound>)
                    : unreadableOf(error),
            ),
            Effect.tapError((error) =>
              error instanceof CanaryUnreadable
                ? Effect.logWarning(
                    `the canary could not be read: ${error.reason}`,
                  )
                : Effect.void,
            ),
          );

        return Canary.of({
          report: client.report.get().pipe(
            Effect.map((report) => new CanaryReading({ report })),
            bounded,
            Effect.withSpan("Canary.report"),
          ),
          events: Effect.fn("Canary.events")(function* (query: EventsQuery) {
            return yield* bounded(client.report.events({ query }));
          }),
          event: Effect.fn("Canary.event")(function* (eventId: CanaryEventId) {
            yield* Effect.annotateCurrentSpan({
              "durablehooks.canary.event.id": eventId,
            });
            return yield* bounded(client.report.event({ params: { eventId } }));
          }),
        });
      }),
    );
}
