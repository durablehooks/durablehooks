/**
 * `dh apply` makes a config file the environment's routing, and
 * `dh routing` shows what is applied. Both show each source's address
 * whole, host and all, for a person to give a provider, and how each
 * source routing says something of verifies.
 *
 * After applying routing in which a source verifies, `dh apply` reads the
 * sources' overview and warns on stderr of each that has no secret (with
 * the command that sets one) or is in report mode (`SourcesFormat.ts`).
 * Routing in which none verifies is applied and printed as it always was,
 * with no further call.
 */
import { RoutingGroup } from "@durablehooks/api/Api";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import * as ConfigFile from "../ConfigFile.ts";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import {
  actedOnEnvironment,
  answerOf,
  type ApiClient,
  environmentOf,
  sessionEnded,
  show,
  target,
  client,
} from "../Dh.ts";
import * as Ingest from "../Ingest.ts";
import * as SourcesFormat from "../SourcesFormat.ts";

const { endpoints } = RoutingGroup;

/** The routing, for a person: each connection with its source's address. */
const routingFor =
  (api: ApiClient, environmentId: EnvironmentId, local: boolean) =>
  (applied: AppliedRouting) =>
    Effect.map(Ingest.baseOfEnvironment(api, environmentId, local), (ingest) =>
      [
        DeliveryFormat.routing(applied, ingest),
        ...(applied.appliedAt === null
          ? []
          : SourcesFormat.routingSources(applied.definition)),
      ].join("\n"),
    );

export const apply = Command.make(
  "apply",
  {
    config: Flag.String("config").pipe(
      Flag.withAlias("c"),
      Flag.withDescription("The config file to apply"),
      Flag.withDefault(ConfigFile.defaultPath),
    ),
  },
  Effect.fn(function* ({ config }) {
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const definition = yield* ConfigFile.load(config);
    const api = yield* client;
    const applied = yield* api.routing.apply({
      params: { environmentId },
      payload: definition,
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(
      answerOf(endpoints.apply),
      applied,
      routingFor(api, environmentId, where.api.local),
    );
    // What to do about the sources that verify: on stderr, after the
    // result. Routing applied is not undone by an overview that could not
    // be read, so that only goes unsaid.
    if (SourcesFormat.verifiesIn(applied.definition).size > 0) {
      const overview = yield* api.sources
        .list({ params: { environmentId } })
        .pipe(Effect.option);
      if (Option.isSome(overview)) {
        for (const warning of SourcesFormat.applyWarnings(overview.value)) {
          yield* Console.error(warning);
        }
      }
    }
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Make a config file the environment's routing, replacing what was there, and warn of each source that verifies with no secret, or only reports",
  ),
);

export const routing = Command.make(
  "routing",
  {},
  Effect.fn(function* () {
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const api = yield* client;
    const applied = yield* api.routing.get({ params: { environmentId } });
    yield* show(
      answerOf(endpoints.get),
      applied,
      routingFor(api, environmentId, where.api.local),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Show the environment's routing, and how each of its sources verifies",
  ),
);
