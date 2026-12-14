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
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { Environment } from "./Environment.ts";
import { GuestInbox } from "./GuestInbox.ts";
import { Sandbox } from "./Sandbox.ts";
import SandboxLive from "./SandboxLive.ts";
import GuestInboxLive from "./GuestInboxLive.ts";
import EnvironmentLive from "./EnvironmentLive.ts";

export class EnvironmentHost extends Cloudflare.Worker<
  EnvironmentHost,
  // Alchemy's own spelling for "no bindings of its own".
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  {},
  Environment | GuestInbox | Sandbox
>()("EnvironmentHost") {}

export default EnvironmentHost.make(
  // Its traces, the object's calls among them, go to the notifier, which
  // tells of the errors in them.
  Effect.map(ErrorTail.props, (tail) => ({ main: import.meta.url, ...tail })),
  Effect.gen(function* () {
    yield* Environment;
    yield* GuestInbox;
    yield* Sandbox;

    return {
      fetch: Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        SandboxLive.pipe(
          Layer.provide(Cloudflare.SecretsStore.ReadSecretBinding),
        ),
        GuestInboxLive,
        EnvironmentLive.pipe(
          Layer.provide(Cloudflare.Workers.FetchBinding),
          Layer.provide(Cloudflare.Queues.WriteQueueBinding),
          Layer.provide(Cloudflare.SecretsStore.ReadSecretBinding),
        ),
      ),
    ),
  ),
);
