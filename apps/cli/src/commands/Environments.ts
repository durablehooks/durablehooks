/**
 * `dh environments`: a workspace's environments, and a new one. Each has
 * its own webhook data and its own ingest address.
 */
import { EnvironmentsGroup } from "@durablehooks/api/Api";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import {
  actedOn,
  answerOf,
  client,
  nameArgument,
  sessionEnded,
  show,
  workspaceFlag,
} from "../Dh.ts";
import * as TenancyFormat from "../TenancyFormat.ts";
import { workspaceOf } from "./Workspaces.ts";

const { endpoints } = EnvironmentsGroup;

const list = Command.make(
  "list",
  { workspace: workspaceFlag },
  Effect.fn(function* (input) {
    const api = yield* client;
    const all = yield* api.environments.list({
      params: { workspaceId: yield* workspaceOf(input.workspace) },
    });
    yield* show(answerOf(endpoints.list), all, (environments) =>
      environments.length === 0
        ? "No environments. Create one: dh environments create <name>"
        : environments.map(TenancyFormat.environmentLine).join("\n"),
    );
  }, sessionEnded),
).pipe(Command.withDescription("List environments"), Command.withAlias("ls"));

const create = Command.make(
  "create",
  { name: nameArgument, workspace: workspaceFlag },
  Effect.fn(function* (input) {
    const api = yield* client;
    const workspaceId = yield* workspaceOf(input.workspace);
    const environment = yield* api.environments.create({
      params: { workspaceId },
      payload: { name: input.name },
    });
    yield* actedOn(`workspace ${workspaceId}`);
    yield* show(
      answerOf(endpoints.create),
      environment,
      TenancyFormat.environmentCreated,
    );
  }, sessionEnded),
).pipe(Command.withDescription("Create an environment"));

const personal = Command.make(
  "local",
  {
    workspace: workspaceFlag,
    id: Flag.Boolean("id").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Print just the environment ID for shell scripts"),
    ),
  },
  Effect.fn(function* ({ workspace, id }) {
    const api = yield* client;
    const workspaceId = yield* workspaceOf(workspace);
    const value = yield* api.environments.local({ params: { workspaceId } });
    yield* actedOn(`workspace ${workspaceId}`);
    yield* show(
      answerOf(endpoints.local),
      value,
      id ? (env) => env.id : TenancyFormat.environmentLine,
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Open or create your hosted development environment, without switching targets",
  ),
);

export const environments = Command.make("environments").pipe(
  Command.withDescription("Manage environments"),
  Command.withAlias("envs"),
  Command.withSubcommands([list, create, personal]),
);
