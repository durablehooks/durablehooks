/**
 * `dh workspaces`: the workspaces the caller belongs to, a new one, and the
 * people in one. Also `workspaceOf`, the workspace a command acts in, which
 * `dh environments` shares.
 */
import { WorkspacesGroup } from "@durablehooks/api/Api";
import type { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Effect, Option } from "effect";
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
import * as Selection from "../Selection.ts";
import * as TenancyFormat from "../TenancyFormat.ts";

const { endpoints } = WorkspacesGroup;

/** The workspace named, or the only one the caller is in. */
export const workspaceOf = Effect.fnUntraced(function* (
  named: Option.Option<WorkspaceId>,
) {
  if (Option.isSome(named)) {
    return named.value;
  }
  const api = yield* client;
  return yield* Effect.fromResult(
    Selection.workspaceOf(yield* api.workspaces.list()),
  );
});

const list = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const api = yield* client;
    const all = yield* api.workspaces.list();
    yield* show(answerOf(endpoints.list), all, (workspaces) =>
      workspaces.length === 0
        ? "No workspaces. Create one: dh workspaces create <name>"
        : workspaces.map(TenancyFormat.workspaceLine).join("\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription("List your workspaces"),
  Command.withAlias("ls"),
);

const create = Command.make(
  "create",
  { name: nameArgument },
  Effect.fn(function* (input) {
    const api = yield* client;
    const workspace = yield* api.workspaces.create({ payload: input });
    yield* actedOn();
    yield* show(
      answerOf(endpoints.create),
      workspace,
      (created) => `Created ${TenancyFormat.workspaceLine(created)}`,
    );
  }, sessionEnded),
).pipe(Command.withDescription("Create a workspace"));

const members = Command.make(
  "members",
  { workspace: workspaceFlag },
  Effect.fn(function* (input) {
    const api = yield* client;
    const all = yield* api.workspaces.members({
      params: { workspaceId: yield* workspaceOf(input.workspace) },
    });
    yield* show(answerOf(endpoints.members), all, (people) =>
      people.map(TenancyFormat.memberLine).join("\n"),
    );
  }, sessionEnded),
).pipe(Command.withDescription("List a workspace's members"));

export const workspaces = Command.make("workspaces").pipe(
  Command.withDescription("Manage workspaces"),
  Command.withSubcommands([list, create, members]),
);
