/**
 * The ingest Worker: the public endpoint senders deliver webhooks to.
 *
 * It does as little as possible. It works out which environment a request is
 * for, from the address in the URL, hands the request to that environment's
 * object, and answers only once the object has stored it. A sender that
 * gets a 200 can rely on the webhook being kept; any other answer tells it
 * to send again. What it answers is decided in `IngestHandler.ts`; this
 * file joins that to the directory and the objects.
 *
 * A slug is looked up in the directory on every webhook. An isolate keeps
 * no answers: a cache shared by requests must never make one wait on a
 * lookup another started, which workerd cancels as hung, and none is
 * worth having until the lookup is measured to need it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import { Environment } from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import * as Guest from "@durablehooks/environment/GuestInbox";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer, Option } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as GuestCapture from "./GuestCapture.ts";
import * as IngestAddress from "./IngestAddress.ts";
import * as IngestHandler from "./IngestHandler.ts";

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

export default class IngestWorker extends Cloudflare.Worker<IngestWorker>()(
  "Ingest",
  Effect.map(Effect.all([named, ErrorTail.props]), ([named, tail]) => ({
    main: import.meta.url,
    // Its traces go to the notifier, which tells of the errors in them.
    ...tail,
    dev: { port: devPort },
    ...named,
    domain,
  })),
  Effect.gen(function* () {
    const guests = Guest.client(yield* Guest.GuestInbox.from(EnvironmentHost));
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
        : Effect.map(
            directory.findBySlug(slug.value),
            Option.map((found) => found.id),
          );
    };

    const handlers = {
      environmentAt,
      receive: (input: Parameters<EnvironmentClient.Client["receive"]>[0]) =>
        EnvironmentClient.make(environments, input.environmentId).receive(
          input,
        ),
    };
    const normal = IngestHandler.make(handlers);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = new URL(request.url, "http://ingest").pathname;
        if (
          request.method === "GET" &&
          path === "/.well-known/durablehooks-health"
        )
          return HttpServerResponse.empty({
            status: 204,
            headers: {
              "cache-control": "no-store",
              "x-durablehooks-ingest": "ready",
            },
          });
        if (!path.startsWith("/try/")) return yield* normal;
        return yield* GuestCapture.capture(
          path.slice(5),
          guests,
          (environmentId, source) =>
            Effect.gen(function* () {
              // A claimed URL outlives its preview and points directly at an ID.
              // Never forward through that alias once the directory revoked it.
              if (
                signIn &&
                !(yield* EnvironmentRepositoryD1.exists(db, environmentId))
              )
                return HttpServerResponse.empty({ status: 404 });
              return yield* IngestHandler.make({
                ...handlers,
                kept: { environmentId, source },
              });
            }),
        ).pipe(
          Effect.catch(() =>
            Effect.succeed(HttpServerResponse.empty({ status: 503 })),
          ),
        );
      }),
    };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding)),
) {}
