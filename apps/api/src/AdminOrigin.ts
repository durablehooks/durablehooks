/**
 * Where the admin Worker is served: the control plane's own origin. Its
 * operators sign in there, and the admin Worker passes those few sign-in
 * requests on to this one, so sign-in must trust that origin as it trusts
 * the web Worker's. Nothing else of the control plane is here: this Worker
 * serves none of its API.
 *
 * Nobody states it. The stack gives the API Worker the admin Worker's `url`
 * as Alchemy reports it, as a plain-text binding (`bind`, called from
 * `alchemy.run.ts`), as it does the web origin (`WebOrigin.ts`), and for the
 * same reason: the admin Worker binds this one, and Alchemy resolves the
 * cycle between the two bindings.
 *
 * It is read from the Worker's environment, not through `Config`, so a
 * variable of the same name in the shell that deploys is never bound in its
 * place. While the stack is planned it is unknown; a running Worker that
 * had none would trust no admin origin.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Output } from "alchemy";
import { Effect, Option } from "effect";
import { toOrigin } from "./WebOrigin.ts";

/** The name the admin origin is bound to the API Worker under. */
export const bindingName = "DURABLEHOOKS_ADMIN_ORIGIN";

/**
 * Gives the API Worker the admin Worker's address. Called by the stack; it
 * only records a binding for the deploy.
 */
export const bind = (api: Cloudflare.Worker, adminUrl: Output<string>) =>
  api.bind`AdminOrigin`({
    bindings: [{ type: "plain_text", name: bindingName, text: adminUrl }],
  });

/** The admin origin this Worker was given, once it is running. */
export const adminOrigin = Effect.gen(function* () {
  const env = yield* Cloudflare.Workers.WorkerEnvironment;
  const value: unknown = env[bindingName];
  return typeof value === "string" && value !== ""
    ? Option.some(toOrigin(value))
    : Option.none<string>();
});
