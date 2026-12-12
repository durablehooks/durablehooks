/** Public connection catalogue and setup contract shared by the dashboard, dh and MCP. */
import { Schema } from "effect";
import { ConnectTarget } from "./Connections.ts";
import data from "./catalogue.json" with { type: "json" };

export const Provider = Schema.Literals(["polar", "github"]);
export type Provider = typeof Provider.Type;
export const version = "2026-10";
export const providers = {
  polar: {
    title: "Polar",
    events: data.polar.events,
    defaults: [
      "subscription.active",
      "subscription.created",
      "subscription.updated",
      "subscription.canceled",
      "subscription.uncanceled",
      "subscription.cycled",
      "subscription.revoked",
      "subscription.past_due",
    ],
    instructions:
      "Settings → Webhooks → Add endpoint · Raw · 2026-10 · Standard Webhooks",
    token: "Organization token",
    scope: "webhooks:write",
    docs: "https://polar.sh/docs/integrate/webhooks/endpoints",
  },
  github: {
    title: "GitHub",
    events: data.github.events.filter((name) =>
      [
        "push",
        "pull_request",
        "issues",
        "issue_comment",
        "release",
        "create",
        "delete",
        "fork",
        "pull_request_review",
        "workflow_run",
        "workflow_job",
        "deployment",
        "deployment_status",
        "check_run",
        "check_suite",
        "star",
        "watch",
        "discussion",
        "discussion_comment",
        "status",
        "repository",
        "commit_comment",
        "pull_request_review_comment",
        "label",
        "milestone",
        "public",
        "member",
        "gollum",
        "merge_group",
        "package",
        "registry_package",
        "repository_dispatch",
      ].includes(name),
    ),
    defaults: ["push", "pull_request", "issues"],
    instructions:
      "Repository settings → Webhooks → Add webhook · application/json · Set a secret",
    token: "Fine-grained token",
    scope: "Repository webhooks · Read and write",
    docs: "https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks",
  },
} as const;
export const Catalogue = Schema.Array(
  Schema.Struct({
    name: Provider,
    title: Schema.String,
    events: Schema.Array(Schema.String),
    defaults: Schema.Array(Schema.String),
    instructions: Schema.String,
    token: Schema.String,
    scope: Schema.String,
    docs: Schema.String,
    oauth: Schema.optionalKey(
      Schema.Array(Schema.Literals(["github", "polar", "polar-sandbox"])),
    ),
  }),
);
export const catalogue = Provider.literals.map((name) => ({
  name,
  ...providers[name],
}));

export const Intent = Schema.Struct({
  // Not `verify`: a provider's preset is its own, never the caller's.
  ...ConnectTarget.fields,
  provider: Provider,
  repository: Schema.optionalKey(Schema.String),
  sandbox: Schema.optionalKey(Schema.Boolean),
  events: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Intent = typeof Intent.Type;
export const OAuthApp = Schema.Literals(["github", "polar", "polar-sandbox"]);
export type OAuthApp = typeof OAuthApp.Type;
export const appOf = (input: Intent): OAuthApp =>
  input.provider === "polar" && input.sandbox
    ? "polar-sandbox"
    : input.provider;
export const Approval = Schema.Struct({
  url: Schema.String,
  expiresInSeconds: Schema.Int,
});
export const Setup = Schema.Struct({
  ...Intent.fields,
  // No token prepares an enforced route for manual setup.
  token: Schema.optionalKey(
    Schema.Redacted(
      Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(4096)),
    ),
  ),
});
export type Setup = typeof Setup.Type;
export const ConnectionResult = Schema.Struct({
  source: Schema.String,
  destination: Schema.String,
  provider: Provider,
  endpoint: Schema.String,
  registered: Schema.Boolean,
  events: Schema.Array(Schema.String),
  instructions: Schema.String,
});
export type ConnectionResult = typeof ConnectionResult.Type;
export class SetupError extends Schema.TaggedError<SetupError>()("SetupError", {
  message: Schema.String,
}) {}
const repo = Schema.String.check(
  Schema.isPattern(
    /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/,
  ),
);
export const problem = (input: Setup, oauth = false): string | undefined => {
  const { provider, token, events, sandbox, repository } = input;
  if (
    provider === "github" &&
    (oauth || token || repository !== undefined) &&
    !Schema.is(repo)(repository)
  )
    return "Enter the GitHub repository as owner/repo.";
  if (provider === "polar" && repository !== undefined)
    return "Repositories are only for GitHub.";
  if (provider === "github" && sandbox !== undefined)
    return "Sandbox is only for Polar.";
  if (provider === "polar" && (token || oauth) && sandbox === undefined)
    return "Choose Polar sandbox or production.";
  if (
    events &&
    (!events.length ||
      events.some((event) => !providers[provider].events.includes(event)) ||
      new Set(events).size !== events.length)
  )
    return "Select one or more distinct events offered by this provider.";
  return undefined;
};
