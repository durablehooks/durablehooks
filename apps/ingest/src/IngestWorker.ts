/**
 * The ingest Worker: the public endpoint senders deliver webhooks to.
 *
 * It does as little as possible. It works out which environment a request is
 * for, from the address in the URL, hands the request to that environment's
 * object, and answers only once the object has stored it. A sender that gets a 200 can rely on the webhook
 * being kept; any other answer tells it to send again.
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
 * The name this Worker is deployed under, `in`, when the stack is given
 * short names (`DURABLEHOOKS_SHORT_NAMES`, which only `prod` may set): its
 * `workers.dev` address is then `in.<account>.workers.dev`. Otherwise
 * Alchemy derives a name from the stack, the stage and the Worker, and two
 * stages in one account never collide. Changing it replaces the Worker.
 */
const name = Config.Boolean("DURABLEHOOKS_SHORT_NAMES").pipe(
  Config.withDefault(false),
  Config.map((short) => (short ? "in" : undefined)),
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

const refuse = (
  status: number,
  error: string,
  headers: Record<string, string> = {},
) => HttpServerResponse.json({ error }, { status, headers });

export default class IngestWorker extends Cloudflare.Worker<IngestWorker>()(
  "Ingest",
  { main: import.meta.url, dev: { port: devPort }, name, domain },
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
          return yield* refuse(404, "No environment has this address");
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
