/**
 * The ingest Worker: the public endpoint senders deliver webhooks to.
 *
 * It does as little as possible. It works out which environment a request is
 * for, from the address in the URL, hands the request to that environment's
 * object, and answers only once the object has stored it. A sender that
 * gets a 200 can rely on the webhook being kept; any other answer tells it
 * to send again. What it answers is decided in `IngestHandler.ts`; this
 * file joins that to the directory (`SlugDirectory.ts`) and the objects.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as EnvironmentRepositoryD1 from "@durablehooks/d1/EnvironmentRepositoryD1";
import { Environment } from "@durablehooks/environment/Environment";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import * as Alchemy from "alchemy";
import { Config, Effect, Layer, Option } from "effect";
import * as IngestAddress from "./IngestAddress.ts";
import * as IngestHandler from "./IngestHandler.ts";
import * as SlugDirectory from "./SlugDirectory.ts";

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
    const slugs = yield* SlugDirectory.make((slug) =>
      Effect.map(
        directory.findBySlug(slug),
        Option.map((found) => found.id),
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
        : slugs.find(slug.value);
    };

    /** Forgets the slug an address is, if it is one. */
    const forget = (address: string): Effect.Effect<void> =>
      Option.match(signIn ? IngestAddress.slugOf(address) : Option.none(), {
        onNone: () => Effect.void,
        onSome: slugs.forget,
      });

    return {
      fetch: IngestHandler.make({
        environmentAt,
        receive: (input) =>
          EnvironmentClient.make(environments, input.environmentId).receive(
            input,
          ),
        forget,
      }),
    };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding)),
) {}
