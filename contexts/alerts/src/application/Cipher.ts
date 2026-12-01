/**
 * The port that encrypts an environment's alert webhook for storage and
 * decrypts it again: the alerts context's own, as the signatures context
 * has its own for secrets. Both are kept by the same keys (the secrets key
 * and its keyring, `adapters/secrets-store`), each bound to where it is
 * stored, so a sealed webhook moved to another environment, or read as a
 * secret, does not decrypt.
 *
 * The use cases hold a `SealedWebhook` and hand it back. They know of keys
 * only that each sealed value says which version sealed it, and that the
 * cipher seals with one now (`sealingVersion`), which is what re-encrypting
 * for a rotation asks. Two failures are typed, and neither carries any of
 * the address:
 *
 * - `AlertsKeyUnavailable`: the key could not be read now. Asking again
 *   may work. Nothing is written unencrypted.
 * - `WebhookUnreadable`: these bytes do not decrypt here: altered, moved,
 *   or sealed under a key that is gone. The webhook has to be set again.
 */
import { Context, type Effect, type Redacted, Schema } from "effect";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";

/** A webhook's address encrypted, with what decrypts it. */
export interface SealedWebhook {
  readonly ciphertext: Uint8Array;
  readonly nonce: Uint8Array;
  readonly keyVersion: number;
}

/** The key the webhook is encrypted with could not be read. Try again. */
export class AlertsKeyUnavailable extends Schema.TaggedError<AlertsKeyUnavailable>()(
  "AlertsKeyUnavailable",
  { message: Schema.String },
) {}

/** The stored webhook does not decrypt. */
export class WebhookUnreadable extends Schema.TaggedError<WebhookUnreadable>()(
  "WebhookUnreadable",
  {},
) {}

export class Cipher extends Context.Service<
  Cipher,
  {
    readonly encrypt: (
      environmentId: EnvironmentId,
      url: Redacted.Redacted<string>,
    ) => Effect.Effect<SealedWebhook, AlertsKeyUnavailable>;
    readonly decrypt: (
      environmentId: EnvironmentId,
      sealed: SealedWebhook,
    ) => Effect.Effect<
      Redacted.Redacted<string>,
      AlertsKeyUnavailable | WebhookUnreadable
    >;
    /** The version of the key `encrypt` seals with now. */
    readonly sealingVersion: number;
  }
>()("@durablehooks/alerts/application/Cipher") {}
