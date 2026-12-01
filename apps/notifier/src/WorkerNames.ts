/**
 * What each Worker the notifier hears errors from is called (docs/
 * notices.md, "Errors"): a trace names a Worker by its script's name,
 * which Alchemy makes up for most of them, and an alert reads better as
 * "New error in dispatcher" than as a generated name.
 *
 * Nobody states them. The stack gives this Worker each script's name as
 * Alchemy reports it (`workerName`), one plain-text binding per Worker
 * named for what it is (`DURABLEHOOKS_WORKER_API` and so on), as it gives
 * it the control plane's address (`ControlPlane.ts`). A script no binding
 * names is called by its own name.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Output } from "alchemy";
import { Effect } from "effect";

/** The start of each binding's name; the rest is the Worker's, upper case. */
export const bindingPrefix = "DURABLEHOOKS_WORKER_";

/**
 * Gives the notifier each Worker's script name, by what that Worker is.
 * Called by the stack; it only records bindings for the deploy.
 */
export const bind = (
  notifier: Cloudflare.Worker,
  workers: Readonly<Record<string, Output<string>>>,
) =>
  notifier.bind`WorkerNames`({
    bindings: Object.entries(workers).map(([name, scriptName]) => ({
      type: "plain_text" as const,
      name: `${bindingPrefix}${name.toUpperCase()}`,
      text: scriptName,
    })),
  });

/** What each script is called, from the bindings this Worker was given. */
export const namesFrom = (
  env: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, string> => {
  const names = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    if (
      key.startsWith(bindingPrefix) &&
      typeof value === "string" &&
      value !== ""
    ) {
      names.set(value, key.slice(bindingPrefix.length).toLowerCase());
    }
  }
  return names;
};

/** Names a Worker from its script's name, as the alerts call it. */
export const workerOf =
  (names: ReadonlyMap<string, string>) =>
  (scriptName: string | null): string =>
    scriptName === null || scriptName === ""
      ? "a Worker"
      : (names.get(scriptName) ?? scriptName);

/** The names this Worker was given, read in its outer Effect. */
export const names = Effect.map(Cloudflare.Workers.WorkerEnvironment, (env) =>
  namesFrom(env as Record<string, unknown>),
);
