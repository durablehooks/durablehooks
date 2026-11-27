/**
 * Acme for a test run: the world server started as its own process, the
 * way a person starts it (`bun e2e/acme.ts --port N`), and a client for its
 * control endpoints.
 *
 * `Acme.client(url)` drives one that is already running, such as one a
 * person started by hand.
 */
import { Context, Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import {
  type Behavior,
  type Emit,
  Emitted,
  Everything,
  type ProviderEmit,
  ReceivedPage,
} from "../acme/Wire.ts";
import * as Ports from "./Ports.ts";
import * as Repository from "./Repository.ts";
import * as Supervised from "./Supervised.ts";

/** Acme answered something its client did not expect. */
export class AcmeError extends Schema.TaggedError<AcmeError>()("AcmeError", {
  message: Schema.String,
}) {}

export interface AcmeClient {
  readonly url: string;
  /** The address of a receiver, for a destination. */
  readonly hook: (receiver: string, path?: string) => string;
  readonly emit: (emit: Emit) => Effect.Effect<Emitted, AcmeError>;
  readonly emitStripe: (
    emit: ProviderEmit,
  ) => Effect.Effect<Emitted, AcmeError>;
  readonly emitGithub: (
    emit: ProviderEmit,
  ) => Effect.Effect<Emitted, AcmeError>;
  readonly script: (
    receiver: string,
    behavior: Behavior,
  ) => Effect.Effect<void, AcmeError>;
  /**
   * What a receiver was sent. With `wait`, Acme holds the answer until that
   * many requests have arrived, or `timeout` milliseconds pass.
   */
  readonly received: (
    receiver: string,
    options?: { readonly wait?: number; readonly timeout?: number },
  ) => Effect.Effect<ReceivedPage, AcmeError>;
  readonly everything: Effect.Effect<Everything, AcmeError>;
  readonly reset: Effect.Effect<void, AcmeError>;
  readonly health: Effect.Effect<void, AcmeError>;
  /** Acme's own output, when this run started it. */
  readonly tail: Effect.Effect<string>;
}

export class Acme extends Context.Service<Acme, AcmeClient>()("e2e/Acme") {
  /** Starts Acme on a free port for this run, and stops it with the scope. */
  static readonly local = Layer.effect(
    Acme,
    Effect.gen(function* () {
      const port = yield* Ports.free;
      const process = yield* Supervised.start({
        name: "acme",
        command: globalThis.process.execPath,
        args: [Repository.acme, "--port", String(port)],
        cwd: Repository.root,
        env: Supervised.scrubbedEnvironment({}),
        marker: `${Repository.acme} --port ${port}`,
        ports: [port],
        polite: "SIGTERM",
        grace: "3 seconds",
      });
      yield* process
        .line(/^Acme listening on /, "20 seconds")
        .pipe(Effect.orDie);
      const client = yield* make(`http://localhost:${port}`, process.tail());
      yield* process
        .ready("its health check", client.health, "10 seconds")
        .pipe(Effect.orDie);
      return client;
    }),
  );

  static readonly client = (url: string) =>
    Layer.effect(
      Acme,
      make(url, Effect.succeed("(Acme was not started by this run)")),
    );
}

const make = (url: string, tail: Effect.Effect<string>) =>
  Effect.gen(function* () {
    const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);

    const failed = (what: string) => (error: { readonly message: string }) =>
      new AcmeError({ message: `Acme ${what}: ${error.message}` });

    const post = <S extends Schema.Top>(
      path: string,
      schema: S,
      body: unknown,
    ) =>
      http
        .execute(
          HttpClientRequest.post(`${url}${path}`).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
          Effect.mapError(failed(`POST ${path}`)),
        );

    const get = <S extends Schema.Top>(path: string, schema: S) =>
      http
        .get(`${url}${path}`)
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
          Effect.mapError(failed(`GET ${path}`)),
        );

    /**
     * Sends webhooks through Acme, and says on stderr when any had to be
     * sent again after a 503. Acme sends again as providers do, so a journey
     * still passes; the line keeps a rise in 503s from going unseen.
     */
    const emitting = (path: string, body: { readonly to: string }) =>
      post(path, Emitted, body).pipe(
        Effect.tap((emitted) =>
          emitted.resent === 0
            ? Effect.void
            : Effect.sync(() =>
                console.warn(
                  `acme: resent after 503 ${emitted.resent} time(s), for ${emitted.answers.length} webhook(s) to ${body.to}`,
                ),
              ),
        ),
      );

    const client: AcmeClient = {
      url,
      hook: (receiver, path = "") =>
        `${url}/hooks/${encodeURIComponent(receiver)}${path}`,
      emit: (emit) => emitting("/emit", emit),
      emitStripe: (emit) => emitting("/emit/stripe", emit),
      emitGithub: (emit) => emitting("/emit/github", emit),
      script: (receiver, behavior) =>
        http
          .execute(
            HttpClientRequest.put(
              `${url}/receivers/${encodeURIComponent(receiver)}/behavior`,
            ).pipe(HttpClientRequest.bodyJsonUnsafe(behavior)),
          )
          .pipe(Effect.asVoid, Effect.mapError(failed("PUT behavior"))),
      received: (receiver, options = {}) => {
        const query = new URLSearchParams();
        if (options.wait !== undefined) query.set("wait", String(options.wait));
        if (options.timeout !== undefined)
          query.set("timeout", String(options.timeout));
        return get(
          `/receivers/${encodeURIComponent(receiver)}/received?${query}`,
          ReceivedPage,
        );
      },
      everything: get("/receivers", Everything),
      reset: post("/reset", Schema.Unknown, {}).pipe(Effect.asVoid),
      health: get("/health", Schema.Unknown).pipe(Effect.asVoid),
      tail,
    };
    return client;
  }).pipe(Effect.provide(FetchHttpClient.layer));
