/**
 * Where the web Worker is served: the origin people open the dashboard on.
 * The API needs to know it for two things. Sign-in accepts a request only
 * from an origin it trusts, and the dashboard signs people in from that
 * one. And `dh login` sends a person to the API's `/device`, which sends
 * them on to the dashboard's page for approving a code.
 *
 * Nobody states it. The stack gives the API Worker the web Worker's `url` as
 * Alchemy reports it (its custom domain when it has one, else its
 * `workers.dev` address, and the local server's under `alchemy dev`), as a
 * plain-text binding: `bind`, called from `alchemy.run.ts`. It is bound
 * there rather than in this Worker's own code because the web Worker binds
 * this one: neither Worker imports the other, and Alchemy resolves the cycle
 * between the two bindings when it plans the stack.
 *
 * It is read from the Worker's environment, not through `Config`, so a
 * variable of the same name in the shell that deploys is never bound in its
 * place. While the stack is planned the environment is empty and the origin
 * is unknown; a running Worker always has it. One that did not would trust
 * no origin and send nobody anywhere.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import type { Output } from "alchemy";
import { Effect, Option } from "effect";

/** The name the web origin is bound to the API Worker under. */
export const bindingName = "DURABLEHOOKS_WEB_ORIGIN";

/**
 * Gives the API Worker the web Worker's address. Called by the stack, where
 * both Workers are in hand; it only records a binding for the deploy.
 */
export const bind = (api: Cloudflare.Worker, webUrl: Output<string>) =>
  api.bind`WebOrigin`({
    bindings: [{ type: "plain_text", name: bindingName, text: webUrl }],
  });

/** An address as an origin: an origin has no path, so no trailing slash. */
export const toOrigin = (url: string): string => url.replace(/\/+$/, "");

/** The web origin this Worker was given, once it is running. */
export const webOrigin = Effect.gen(function* () {
  const env = yield* Cloudflare.Workers.WorkerEnvironment;
  const value: unknown = env[bindingName];
  return typeof value === "string" && value !== ""
    ? Option.some(toOrigin(value))
    : Option.none<string>();
});

/**
 * Where a request for the API's `/device` is sent: the dashboard's page for
 * approving a code, with the code the request carried.
 */
export const devicePage = (origin: string, search: string): string =>
  `${origin}${DeviceAuthorization.dashboardPath}${search}`;
