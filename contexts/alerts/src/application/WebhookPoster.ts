/**
 * The port an alert is posted to a webhook through: a JSON body
 * (`Wording.webhook`), with a short timeout, never following a redirect.
 * A 2xx is posted; a 429, a 5xx, a timeout or no answer is `NotSentNow`;
 * anything else is `Refused`.
 */
import { Context, type Effect, type Redacted } from "effect";
import type { WebhookBody } from "../domain/Wording.ts";
import type { NotSentNow, Refused } from "./SendFailures.ts";

export class WebhookPoster extends Context.Service<
  WebhookPoster,
  {
    readonly post: (
      url: Redacted.Redacted<string>,
      body: WebhookBody,
    ) => Effect.Effect<void, NotSentNow | Refused>;
  }
>()("@durablehooks/alerts/application/WebhookPoster") {}
