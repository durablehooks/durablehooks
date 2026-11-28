/**
 * The ingest Worker: the public endpoint senders deliver webhooks to.
 *
 * It does as little as possible. It works out which environment a request is
 * for, from the address in the URL, hands the request to that environment's
 * object, and answers only once the object has stored it. A sender that gets a 200 can rely on the webhook
 * being kept; any other answer tells it to send again.
 *
 * An environment an operator suspended is answered 403 and keeps nothing:
 * a sender that tries again later delivers once it is resumed. One that was
 * deleted is answered as an address nobody has, and the slug is forgotten
 * here at once, so an environment that later takes the slug is found.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import { HttpMethod } from "@durablehooks/delivery/domain/HttpMethod";
import { maxBodyBytes } from "@durablehooks/delivery/domain/ReceivedRequest";
import { Environment } from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import * as Alchemy from "alchemy";
import {
  Cache,
  Config,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
} from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as IngestAddress from "./IngestAddress.ts";
import * as IngestRoute from "./IngestRoute.ts";

/**
 * The port this Worker is served on locally: 4400, unless `DURABLEHOOKS_DEV_INGEST_PORT`
 * says otherwise. Tests set it so they can run beside `bun run dev`.
 */
const devPort = Config.Number("DURABLEHOOKS_DEV_INGEST_PORT").pipe(
  Config.withDefault(4400),
);

/**
 * The custom domain this Worker is served on: `in.<domain>`, under the domain
 * `DURABLEHOOKS_DOMAIN` names. Unset, as it is locally, in the tests and
 * until the domain's zone is in the account being deployed to, the Worker
 * has only its `workers.dev` address and Alchemy leaves custom domains alone.
 */
const domain = Config.String("DURABLEHOOKS_DOMAIN").pipe(
  Config.map((apex) => `in.${apex}`),
  Config.withDefault(undefined),
);

/**
 * The name this Worker is deployed under. On `prod` it is `in`, so its
 * `workers.dev` address is `in.<account>.workers.dev`, short enough to
 * type and show until there is a domain. On every other stage Alchemy
 * derives one from the stack, the stage and the Worker, so stages in one
 * account never collide. A Worker's props cannot ask for the stage, but
 * Alchemy evaluates them where the stack provides it, so it is read as an
 * optional service. Changing the name replaces the Worker.
 */
const named = Effect.serviceOption(Alchemy.Stage).pipe(
  Effect.map((stage) => (Option.contains(stage, "prod") ? { name: "in" } : {})),
);

/** Whether an address must be a slug in the directory. See `IngestAddress`. */
const signInRequired = Config.Boolean("DURABLEHOOKS_AUTH").pipe(
  Config.withDefault(true),
);

/**
 * How long an isolate remembers what a slug names. A slug never comes to
 * name a different environment, so a hit is kept for minutes. A miss is kept
 * briefly: long enough that a flood of guesses costs one query each, short
 * enough that a new environment takes webhooks almost at once.
 */
const rememberHit = Duration.minutes(5);
const rememberMiss = Duration.seconds(10);

const decodeMethod = Schema.decodeUnknownOption(HttpMethod);

const noEnvironment = "No environment has this address";

const refuse = (
  status: number,
  error: string,
  headers: Record<string, string> = {},
) => HttpServerResponse.json({ error }, { status, headers });

export default class IngestWorker extends Cloudflare.Worker<IngestWorker>()(
  "Ingest",
  Effect.map(named, (named) => ({
    main: import.meta.url,
    dev: { port: devPort },
    ...named,
    domain,
  })),
  Effect.gen(function* () {
    const environments = yield* Environment.from(EnvironmentHost);
    const signIn = yield* signInRequired;
    const db = yield* ControlDatabaseResource.bind;

    const directory = yield* Effect.gen(function* () {
      return yield* EnvironmentRepository;
    }).pipe(
      Effect.provide(
        EnvironmentRepositoryD1.layer.pipe(
          Layer.provide(Layer.succeed(ControlDatabase, db)),
        ),
      ),
    );
    const bySlug = yield* Cache.makeWith(
      (slug: Parameters<typeof directory.findBySlug>[0]) =>
        Effect.map(
          directory.findBySlug(slug),
          Option.map((found) => found.id),
        ),
      {
        capacity: 10_000,
        timeToLive: (exit) =>
          Exit.isSuccess(exit)
            ? Option.isSome(exit.value)
              ? rememberHit
              : rememberMiss
            : Duration.zero,
      },
    );

    /** The environment an address names, if it names one. */
    const environmentAt = (
      address: string,
    ): Effect.Effect<Option.Option<EnvironmentId>, PersistenceError> => {
      if (!signIn) {
        return Effect.succeed(IngestAddress.openEnvironment(address));
      }
      const slug = IngestAddress.slugOf(address);
      return Option.isNone(slug)
        ? Effect.succeed(Option.none())
        : Cache.get(bySlug, slug.value);
    };

    return {
      fetch: Effect.gen(function* () {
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

        const environmentId = yield* environmentAt(route.value.address);
        if (Option.isNone(environmentId)) {
          return yield* refuse(404, noEnvironment);
        }

        const body = new Uint8Array(yield* request.arrayBuffer);
        const received = yield* EnvironmentClient.make(
          environments,
          environmentId.value,
        ).receive({
          environmentId: environmentId.value,
          method: method.value,
          path: route.value.path,
          query: url.search.slice(1),
          headers: { ...request.headers },
          body,
        });

        return yield* HttpServerResponse.json({
          id: received.request.id,
          deliveries: received.deliveries,
        });
      }).pipe(
        Effect.catchTag("PayloadTooLarge", (error) =>
          refuse(413, `Body exceeds ${error.limit} bytes`),
        ),
        Effect.catchTag("EnvironmentPaused", () =>
          refuse(403, "This environment is suspended"),
        ),
        // The directory no longer has it, but this isolate remembered the
        // slug: forget it, and answer as for an address nobody has.
        Effect.catchTag("EnvironmentGone", () =>
          Effect.gen(function* () {
            if (signIn) {
              const request = yield* HttpServerRequest.HttpServerRequest;
              const route = IngestRoute.parse(
                new URL(request.url, "http://ingest").pathname,
              );
              const slug = Option.flatMap(route, (found) =>
                IngestAddress.slugOf(found.address),
              );
              if (Option.isSome(slug)) {
                yield* Cache.invalidate(bySlug, slug.value);
              }
            }
            return yield* refuse(404, noEnvironment);
          }),
        ),
        // Anything else means the webhook was not stored: the directory or
        // the object could not be reached, after the control database's own
        // retries. 503 asks the sender to deliver it again, in a second.
        Effect.catch((error) =>
          Effect.logError("request not stored", error).pipe(
            Effect.andThen(
              refuse(503, "Could not store the request", {
                "retry-after": "1",
              }),
            ),
          ),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding)),
) {}
