/**
 * The destinations a test's deliveries are sent to: an `HttpClient` the
 * real `HttpSender` sends through, answering each URL as the test scripts
 * it, and keeping every request that arrived, byte for byte.
 *
 * Nothing here opens a socket or waits on the wall clock. An answer that
 * hangs waits on the `TestClock`, so `HttpSender`'s own timeout ends it
 * when the test moves the clock; one the test holds waits on a `Latch` the
 * test opens. Either way the send is parked (`Parking`), which tells the
 * harness the dispatcher is waiting on the destination, not on itself.
 *
 * A URL no test scripted is refused, as a port nothing listens on is.
 */
import { Context, DateTime, Effect, Latch, Option, Stream } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

/** A request a destination was sent, as it arrived. */
export interface Arrival {
  readonly method: string;
  /** The whole URL, query included. */
  readonly url: string;
  /** Its path alone. */
  readonly path: string;
  /** Every header, lowercased, as the sender set them. */
  readonly headers: Readonly<Record<string, string>>;
  /** The body's bytes, exactly. */
  readonly body: Uint8Array;
  /** When it arrived, on the test's clock. */
  readonly at: DateTime.Utc;
}

/** How a destination answers one request. */
export type Reply =
  | {
      readonly _tag: "Status";
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: Uint8Array;
    }
  /** Never answers: the sender's timeout ends the attempt. */
  | { readonly _tag: "Hang" }
  /** Nothing listens: the connection is refused. */
  | { readonly _tag: "Refused" }
  /** Takes the request and hangs up before answering. */
  | { readonly _tag: "Cut" }
  /** Answers `then` once the test opens `until`. */
  | {
      readonly _tag: "Held";
      readonly until: Latch.Latch;
      readonly then: Reply;
    };

const encoder = new TextEncoder();

/** An answer with this status, and optionally headers and a body. */
export const status = (
  code: number,
  options: {
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string | Uint8Array;
  } = {},
): Reply => ({
  _tag: "Status",
  status: code,
  headers: options.headers ?? {},
  body:
    typeof options.body === "string"
      ? encoder.encode(options.body)
      : (options.body ?? encoder.encode("")),
});

/** 200, with a body that says thanks. */
export const ok: Reply = status(200, { body: "thanks" });
export const hang: Reply = { _tag: "Hang" };
export const refused: Reply = { _tag: "Refused" };
export const cut: Reply = { _tag: "Cut" };
/** Waits for the test to open `until`, then answers `then`. */
export const held = (until: Latch.Latch, then: Reply): Reply => ({
  _tag: "Held",
  until,
  then,
});

/** How a destination answers, from what arrived. */
export type Answer = (arrival: Arrival) => Reply;

/**
 * Where the dispatcher in the harness tells it that a send is waiting on
 * a destination: `park` wraps the wait.
 */
export class Parking extends Context.Service<
  Parking,
  {
    /** Runs `wait`, parked until `released` says it may go on. */
    readonly park: <A, E>(
      wait: Effect.Effect<A, E>,
      released: () => boolean,
    ) => Effect.Effect<A, E>;
  }
>()("@durablehooks/environment/test/Parking") {}

const parked = <A, E>(wait: Effect.Effect<A, E>, released: () => boolean) =>
  Effect.flatMap(Effect.serviceOption(Parking), (parking) =>
    Option.match(parking, {
      onNone: () => wait,
      onSome: ({ park }) => park(wait, released),
    }),
  );

/** The URL a reply is looked up by: without its query or fragment. */
const keyOf = (url: URL) => `${url.origin}${url.pathname}`;

const bodyOf = (request: HttpClientRequest.HttpClientRequest): Uint8Array =>
  request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();

const transportError = (
  request: HttpClientRequest.HttpClientRequest,
  message: string,
) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      cause: new Error(message),
    }),
  });

/**
 * A response whose body is there at once: a web `Response`'s own stream
 * is read through promises, which the test clock does not wait for.
 */
const responseOf = (
  request: HttpClientRequest.HttpClientRequest,
  reply: Extract<Reply, { _tag: "Status" }>,
): HttpClientResponse.HttpClientResponse => {
  const response = HttpClientResponse.fromWeb(
    request,
    new Response(reply.body.byteLength === 0 ? null : reply.body.slice(), {
      status: reply.status,
      headers: { ...reply.headers },
    }),
  );
  Object.defineProperty(response, "stream", {
    value:
      reply.body.byteLength === 0
        ? Stream.empty
        : Stream.succeed(reply.body.slice()),
  });
  return response;
};

/** The destinations, scripted by URL, and what each was sent. */
export const make = () => {
  const answers = new Map<string, Answer>();
  const arrivals: Array<Arrival> = [];

  const answer = (
    request: HttpClientRequest.HttpClientRequest,
    reply: Reply,
  ): Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  > => {
    switch (reply._tag) {
      case "Status":
        return Effect.succeed(responseOf(request, reply));
      case "Refused":
        return Effect.fail(
          transportError(
            request,
            "Unable to connect. Is the computer able to access the url? (ECONNREFUSED)",
          ),
        );
      case "Cut":
        return Effect.fail(
          transportError(
            request,
            "The socket connection was closed unexpectedly.",
          ),
        );
      case "Hang":
        // Released only by the sender's timeout, on the test's clock.
        return parked(Effect.never, () => false);
      case "Held":
        return Effect.flatMap(
          parked(reply.until.await, () => reply.until.isOpen()),
          () => answer(request, reply.then),
        );
    }
  };

  const client = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const arrival: Arrival = {
        method: request.method,
        url: url.toString(),
        path: url.pathname,
        headers: { ...request.headers },
        body: bodyOf(request).slice(),
        at: yield* DateTime.now,
      };
      arrivals.push(arrival);
      const respond = answers.get(keyOf(url));
      return yield* answer(
        request,
        respond === undefined ? refused : respond(arrival),
      );
    }),
  );

  return {
    /** The `HttpClient` the dispatcher sends through. */
    client,
    /**
     * Answers requests to `url` (its query left out) with `respond`, or
     * always with one reply. Replaces what was said of it before.
     */
    answer: (url: string, respond: Answer | Reply) => {
      answers.set(
        keyOf(new URL(url)),
        typeof respond === "function" ? respond : () => respond,
      );
    },
    /** Everything sent to any destination, in order. */
    arrivals: (): ReadonlyArray<Arrival> => [...arrivals],
    /** What was sent of one delivery, by the delivery's id header. */
    arrivalsOf: (deliveryId: string): ReadonlyArray<Arrival> =>
      arrivals.filter(
        (arrival) =>
          arrival.headers["x-durablehooks-delivery-id"] === deliveryId,
      ),
  };
};

export type Destinations = ReturnType<typeof make>;
