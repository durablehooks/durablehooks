/**
 * The operator log in words a person reads. The server names an action
 * with a dotted name from its code (`environment.suspend`) and what it was
 * done to with a kind (`environment`) and an identifier. Each known one has
 * a phrase here; one this app does not know yet, from a newer server, is
 * shown as the server named it, so nothing in the log is ever hidden.
 *
 * Pure functions, so a view shows the same row for the same entry.
 */
import type {
  Outcome,
  Target,
} from "@durablehooks/tenancy/domain/OperatorAction";

const actions: Readonly<Record<string, string>> = {
  "operator.sign-in": "Signed in",
  "sign-up.allow": "Allowed an address to sign up",
  "sign-up.disallow": "Stopped an address signing up",
  "person.end-sessions": "Signed a person out everywhere",
  "person.disable": "Disabled an account",
  "person.enable": "Enabled an account",
  "api-key.revoke": "Revoked an API key",
  "environment.suspend": "Suspended an environment",
  "environment.resume": "Resumed an environment",
  "environment.delete": "Deleted an environment",
};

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

/** How an action ended, as a status shows it. */
export const outcomes: Readonly<
  Record<
    Outcome,
    {
      readonly text: string;
      readonly tone: "success" | "destructive" | "warning" | "none";
      /** What the word means, for a pointer that rests on it. */
      readonly title: string;
    }
  >
> = {
  succeeded: {
    text: "Succeeded",
    tone: "success",
    title: "It was done.",
  },
  failed: {
    text: "Failed",
    tone: "destructive",
    title: "It was refused or went wrong, and was not done.",
  },
  interrupted: {
    text: "Interrupted",
    tone: "none",
    title: "It was stopped part-way: whether it took effect is not known.",
  },
  started: {
    text: "Never ended",
    tone: "warning",
    title:
      "Its end could not be recorded: it may or may not have taken effect.",
  },
};
