/**
 * The operator log in words a person reads. The server names an action
 * with a dotted name from its code (`environment.suspend`) and what it was
 * done to with a kind (`environment`) and an identifier. Each known one has
 * a phrase here; one this app does not know yet, from a newer server, is
 * shown as the server named it, so nothing in the log is ever hidden.
 *
 * A phrase names the action, not its completion ("Suspend an environment",
 * never "Suspended"): a row's outcome, beside it, says whether it was
 * done, and a refused sign-in must not read as one that happened.
 *
 * Pure functions, so a view shows the same row for the same entry.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type {
  Outcome,
  Target,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Schema } from "effect";
import {
  canaryHref,
  environmentHref,
  personHref,
  settingsHref,
  workspaceHref,
} from "../routes.ts";

/** Every action the server records, by the name it records it with. */
const actions: Readonly<Record<string, string>> = {
  "operator.sign-in": "Sign in",
  "operator.passkey-sign-in": "Sign in with a passkey",
  "sign-up.allow": "Allow an address to sign up",
  "sign-up.disallow": "Stop an address signing up",
  "sign-up.invite": "Mail an address that it may sign up",
  "sign-up.invite-again": "Mail an address again that it may sign up",
  "person.end-sessions": "End a person's sessions",
  "person.disable": "Disable an account",
  "person.enable": "Enable an account",
  "api-key.revoke": "Revoke an API key",
  "environment.suspend": "Suspend an environment",
  "environment.resume": "Resume an environment",
  "environment.delete": "Delete an environment",
  "secrets-key.reseal": "Re-encrypt secrets under the sealing key",
  "canary.run": "Run the canary",
  "slack.channels": "Choose the Slack channels",
};

/** Every action this app knows, by name, in the order a list offers them. */
export const known: ReadonlyArray<{
  readonly name: string;
  readonly text: string;
}> = Object.entries(actions).map(([name, text]) => ({ name, text }));

/** An action's phrase, and whether it is one this app knows. */
export const action = (
  name: string,
): { readonly text: string; readonly known: boolean } => {
  const text = actions[name];
  return text === undefined
    ? { text: name, known: false }
    : { text, known: true };
};

const kinds: Readonly<Record<string, string>> = {
  user: "Person",
  "sign-up-address": "Address",
  "api-key": "API key",
  environment: "Environment",
  workspace: "Workspace",
  canary: "Canary",
  slack: "Slack",
};

/** What kind of thing a target is, as a word: the kind itself if unknown. */
export const kind = (name: string): string => kinds[name] ?? name;

/**
 * What an action was done to, in a few words: its kind, and what it was
 * called then if the log kept that, or else its identifier.
 */
export const target = (
  target: Target,
): { readonly kind: string; readonly name: string } => ({
  kind: kind(target.kind),
  name: target.label ?? target.id,
});

const isUserId = Schema.is(UserId);
const isWorkspaceId = Schema.is(WorkspaceId);
const isEnvironmentId = Schema.is(EnvironmentId);

/**
 * Where a target's own screen is, for a person, a workspace, an
 * environment, the canary or Slack's channels (the Settings screen):
 * `null` for anything else, or an identifier
 * that is not one. An environment's link leads to it even after it was
 * deleted, where its screen says it is gone. A run of the canary leads to
 * its screen, with the events of the one scenario it named if it named
 * one (its `id` is the names, `*` for every scenario).
 */
export const targetHref = (target: Target): string | null => {
  switch (target.kind) {
    case "user":
      return isUserId(target.id) ? personHref(target.id) : null;
    case "workspace":
      return isWorkspaceId(target.id) ? workspaceHref(target.id) : null;
    case "environment":
      return isEnvironmentId(target.id) ? environmentHref(target.id) : null;
    case "canary":
      return target.id === "*" || target.id.includes(",")
        ? canaryHref()
        : canaryHref(target.id);
    case "slack":
      return settingsHref();
    default:
      return null;
  }
};

/** Every way an action ends, in the order a filter offers them. */
export const outcomeOrder: ReadonlyArray<Outcome> = [
  "succeeded",
  "failed",
  "started",
  "interrupted",
];

/** How an action ended, as a status shows it. */
export const outcomes: Readonly<
  Record<
    Outcome,
    {
      readonly text: string;
      readonly tone: "success" | "destructive" | "warning" | "none";
      /**
       * What the word leaves open, for a pointer that rests on it: none
       * where the word says it all.
       */
      readonly title?: string | undefined;
    }
  >
> = {
  succeeded: {
    text: "Succeeded",
    tone: "success",
  },
  failed: {
    text: "Failed",
    tone: "destructive",
    title: "Refused or went wrong, so not done",
  },
  interrupted: {
    text: "Interrupted",
    tone: "none",
    title: "Stopped part-way; whether it took effect is not known",
  },
  started: {
    text: "Never ended",
    tone: "warning",
    title: "Its end was not recorded; it may or may not have taken effect",
  },
};
