/**
 * `dh keys`: the environment's API keys, the credentials for programs. A
 * key's secret is printed once, when it is created.
 */
import { KeysGroup } from "@durablehooks/api/Api";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import {
  actedOnEnvironment,
  answerOf,
  client,
  environment,
  nameArgument,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as TenancyFormat from "../TenancyFormat.ts";

const { endpoints } = KeysGroup;

const list = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const environmentId = yield* environment;
    const api = yield* client;
    const all = yield* api.keys.list({ params: { environmentId } });
    yield* show(answerOf(endpoints.list), all, (keys) =>
      keys.length === 0
        ? "No API keys."
        : keys.map(TenancyFormat.keyLine).join("\n"),
    );
  }, sessionEnded),
).pipe(Command.withDescription("List API keys"), Command.withAlias("ls"));

const create = Command.make(
  "create",
  { name: nameArgument },
  Effect.fn(function* (input) {
    const environmentId = yield* environment;
    const api = yield* client;
    const issued = yield* api.keys.issue({
      params: { environmentId },
      payload: input,
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.issue), issued, TenancyFormat.keyIssued);
  }, sessionEnded),
).pipe(Command.withDescription("Create an API key (its secret is shown once)"));

const revoke = Command.make(
  "revoke",
  {
    id: Argument.String("key-id").pipe(
      Argument.withDescription("Key ID (key_...)"),
      Argument.withSchema(ApiKeyId),
    ),
  },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const key = yield* api.keys.revoke({
      params: { environmentId, keyId: id },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(
      answerOf(endpoints.revoke),
      key,
      (revoked) => `Revoked ${revoked.name} (${revoked.id})`,
    );
  }, sessionEnded),
).pipe(Command.withDescription("Revoke an API key"));

export const keys = Command.make("keys").pipe(
  Command.withDescription("Manage API keys"),
  Command.withSubcommands([list, create, revoke]),
);
