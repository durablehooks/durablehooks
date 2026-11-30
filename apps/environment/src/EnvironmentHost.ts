/**
 * The Worker that hosts the environment object. Cloudflare runs a Durable
 * Object inside exactly one Worker's script, and this is that Worker. It
 * serves nothing itself: other Workers bind to the object with
 * `Environment.from(EnvironmentHost)`.
 *
 * It is the one Worker the secrets key is bound to (`SecretsKeySecret`):
 * secrets are encrypted and decrypted only in the object.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { Environment } from "./Environment.ts";
import EnvironmentLive from "./EnvironmentLive.ts";

export class EnvironmentHost extends Cloudflare.Worker<
  EnvironmentHost,
  // Alchemy's own spelling for "no bindings of its own".
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  {},
  Environment
>()("EnvironmentHost") {}

export default EnvironmentHost.make(
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* Environment;

    return {
      fetch: Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    };
  }).pipe(
    Effect.provide(
      EnvironmentLive.pipe(
        Layer.provide(Cloudflare.Queues.WriteQueueBinding),
        Layer.provide(Cloudflare.SecretsStore.ReadSecretBinding),
      ),
    ),
  ),
);
