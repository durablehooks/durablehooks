/**
 * `dh environments`: a workspace's environments, and a new one. Each has
 * its own webhook data and its own ingest address.
 */
import { EnvironmentsGroup } from "@durablehooks/api/Api";
import { Effect } from "effect";
import { Command } from "effect/cli";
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
        ? "No environments yet. Create one with `dh environments create <name>`."
        : environments.map(TenancyFormat.environmentLine).join("\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription("List a workspace's environments"),
  Command.withAlias("ls"),
);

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
    yield* actedOn(`In workspace ${workspaceId}`);
    yield* show(
      answerOf(endpoints.create),
      environment,
      TenancyFormat.environmentCreated,
    );
  }, sessionEnded),
).pipe(Command.withDescription("Create an environment in a workspace"));

export const environments = Command.make("environments").pipe(
  Command.withDescription(
    "Each environment has its own webhook data and its own ingest address",
  ),
  Command.withAlias("envs"),
  Command.withSubcommands([list, create]),
);
