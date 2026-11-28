/**
 * Where the ingest Worker is served: the origin senders post webhooks to.
 * The API says it to its clients (`GET /v1/addresses`), so `dh send` and
 * the dashboard address ingest from what the API they talk to answers, and
 * neither is told it any other way.
 *
 * Nobody states it. The stack gives the API Worker the ingest Worker's `url`
 * as Alchemy reports it (its custom domain when it has one, else its
 * `workers.dev` address, and the local server's under `alchemy dev`), as a
 * plain-text binding: `bind`, called from `alchemy.run.ts`, where both
 * Workers are in hand. Neither Worker's code imports the other.
 *
 * It is read from the Worker's environment, not through `Config`, so a
 * variable of the same name in the shell that deploys is never bound in its
 * place. While the stack is planned the environment is empty and the origin
 * is unknown; a running Worker always has it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Output } from "alchemy";
import { Effect, Option } from "effect";
import { toOrigin } from "./WebOrigin.ts";

/** The name the ingest origin is bound to the API Worker under. */
export const bindingName = "DURABLEHOOKS_INGEST_ORIGIN";

/**
 * Gives the API Worker the ingest Worker's address. Called by the stack; it
 * only records a binding for the deploy.
 */
export const bind = (api: Cloudflare.Worker, ingestUrl: Output<string>) =>
  api.bind`IngestOrigin`({
    bindings: [{ type: "plain_text", name: bindingName, text: ingestUrl }],
  });

/** The ingest origin this Worker was given, once it is running. */
export const ingestOrigin = Effect.gen(function* () {
  const env = yield* Cloudflare.Workers.WorkerEnvironment;
  const value: unknown = env[bindingName];
  return typeof value === "string" && value !== ""
    ? Option.some(toOrigin(value))
    : Option.none<string>();
});
