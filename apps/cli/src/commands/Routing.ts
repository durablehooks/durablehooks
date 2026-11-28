/**
 * `dh apply` makes a config file the environment's routing, and
 * `dh routing` shows what is applied. Both show each source's address
 * whole, host and all, for a person to give a provider.
 */
import { RoutingGroup } from "@durablehooks/api/Api";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { Effect } from "effect";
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

const { endpoints } = RoutingGroup;

/** The routing, for a person: each connection with its source's address. */
const routingFor =
  (api: ApiClient, environmentId: EnvironmentId, local: boolean) =>
  (applied: AppliedRouting) =>
    Effect.map(Ingest.baseOfEnvironment(api, environmentId, local), (ingest) =>
      DeliveryFormat.routing(applied, ingest),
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
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Make a config file the environment's routing, replacing what was there",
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
).pipe(Command.withDescription("Show the environment's routing"));
