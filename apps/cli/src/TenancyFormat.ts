/**
 * How workspaces, environments and API keys are shown in a terminal. With
 * `--json` none of this is used: the API's encoding is printed as it is.
 */
import type { IssuedApiKey } from "@durablehooks/tenancy/application/ApiKeys";
import type { ApiKey } from "@durablehooks/tenancy/domain/ApiKey";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import type { Member } from "@durablehooks/tenancy/domain/Member";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import type { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Redacted } from "effect";
import { printable } from "./Printable.ts";

export const workspaceLine = (workspace: Workspace): string =>
  `${workspace.id}  ${workspace.name}`;

/** One line per member: role, address, name. */
export const memberLine = (member: Member): string =>
  [member.role.padEnd(6), member.email, member.name].join("  ");

/**
 * One line per environment: identifier, ingest path, name, and the machine
 * `dh listen` last connected from, if one ever has. Only its name: whether
 * it is there now is `dh listener`'s to say. The name is the machine's own
 * choice, so it is printed without its control characters (`Printable.ts`).
 */
export const environmentLine = (environment: Environment): string =>
  [
    environment.id,
    `/in/${environment.slug}`,
    environment.name,
    ...(environment.machine === null
      ? []
      : [`linked from ${printable(environment.machine.name)}`]),
  ].join("  ");

/** A new environment, with what to do with it next. */
export const environmentCreated = (environment: Environment): string =>
  [
    `Created ${environmentLabel(environment)}`,
    `  send to  /in/${environment.slug}/<source>`,
    `Use it: dh use ${environment.slug}`,
  ].join("\n");

/** An environment as one phrase: its name, and the identifier to type. */
export const environmentLabel = (environment: Environment): string =>
  `${environment.name} (${environment.id})`;

/**
 * The environment `dh use` switched to, at which API, then its workspace
 * and where to send webhooks.
 */
export const switched = (options: {
  readonly workspace: Workspace;
  readonly environment: Environment;
  readonly ingest: string;
  readonly apiUrl: string;
}): string =>
  [
    `Using ${environmentLabel(options.environment)} at ${options.apiUrl}`,
    `  workspace  ${options.workspace.name}`,
    `  send to    ${options.ingest}/<source>`,
  ].join("\n");

/** The environment plain commands now act on, and where to send webhooks. */
export const inUse = (options: {
  readonly workspace: Workspace;
  readonly environment: Environment;
  readonly ingest: string;
}): string =>
  [
    `  workspace    ${options.workspace.name}`,
    `  environment  ${environmentLabel(options.environment)}`,
    `  send to      ${options.ingest}/<source>`,
  ].join("\n");

const keyState = (key: ApiKey): string => {
  if (key.revokedAt !== null) {
    return `revoked ${DateTime.formatIso(key.revokedAt)}`;
  }
  return key.lastUsedAt === null
    ? "never used"
    : `last used ${DateTime.formatIso(key.lastUsedAt)}`;
};

/** One line per key: identifier, the start of its secret, name, state. */
export const keyLine = (key: ApiKey): string =>
  [key.id, `${key.hint}…`, key.name, keyState(key)].join("  ");

/** A new key. The secret is printed here and can never be shown again. */
export const keyIssued = (issued: IssuedApiKey): string => {
  const secret = Redacted.value(issued.secret);
  return [
    `Created ${issued.key.name} (${issued.key.id})`,
    "",
    `  ${secret}`,
    "",
    "Copy it now: it is not shown again.",
    `  export DURABLEHOOKS_API_KEY=${secret}`,
    `  export DURABLEHOOKS_ENVIRONMENT=${issued.key.environmentId}`,
  ].join("\n");
};

export const principal = (who: Principal): string => {
  switch (who._tag) {
    case "Anyone":
      return "Sign-in off: every request is allowed";
    case "SignedInUser":
      return `Logged in as user ${who.userId}`;
    case "KeyHolder":
      return `API key ${who.keyId} (environment ${who.environmentId})`;
  }
};
