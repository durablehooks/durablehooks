/**
 * Where the dashboard is, so an alert links to its issue and to the
 * environment's alert settings.
 *
 * Nobody states it. The stack gives this Worker the web Worker's `url` as
 * Alchemy reports it, as a plain-text binding (`bind`, called from
 * `alchemy.run.ts`), as it gives the API Worker the same address
 * (`apps/api/src/WebOrigin.ts`, which an app may not import). It is read
 * from the Worker's environment, not through `Config`, so a variable of
 * the same name in the shell that deploys is never bound in its place.
 * While the stack is planned it is unknown, and an alert then links
 * nowhere.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Output } from "alchemy";
import { Effect, Option } from "effect";

/** The name the web origin is bound to this Worker under. */
export const bindingName = "DURABLEHOOKS_WEB_ORIGIN";

/** Gives the alerter the web Worker's address. Called by the stack. */
export const bind = (alerter: Cloudflare.Worker, webUrl: Output<string>) =>
  alerter.bind`WebOrigin`({
    bindings: [{ type: "plain_text", name: bindingName, text: webUrl }],
  });

/** An address as an origin: without the slashes it may end with. */
const toOrigin = (url: string): string => url.replace(/\/+$/, "");

/** The web origin this Worker was given, once it is running. */
export const webOrigin = Effect.gen(function* () {
  const env = yield* Cloudflare.Workers.WorkerEnvironment;
  const value: unknown = env[bindingName];
  return typeof value === "string" && value !== ""
    ? Option.some(toOrigin(value))
    : Option.none<string>();
});
