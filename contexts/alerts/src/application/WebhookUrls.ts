/**
 * The port the alerter reads an environment's webhook through, decrypted,
 * at the moment it posts: asked of the environment, which alone decrypts
 * it, and refused (`Refused`) where the deployment does not post to such an
 * address. `None` once it is removed. The address is `Redacted`, and
 * nothing here logs or spans it.
 */
import { Context, type Effect, type Option, type Redacted } from "effect";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { NotSentNow, Refused } from "./SendFailures.ts";

export class WebhookUrls extends Context.Service<
  WebhookUrls,
  {
    readonly of: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      Option.Option<Redacted.Redacted<string>>,
      NotSentNow | Refused
    >;
  }
>()("@durablehooks/alerts/application/WebhookUrls") {}
