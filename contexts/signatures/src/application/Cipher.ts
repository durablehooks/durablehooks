/**
 * The port that encrypts a secret for storage and decrypts it again, bound
 * to where it is stored (`SecretAddress`): sealed bytes moved to another
 * environment, kind, name or version do not decrypt.
 *
 * How, and with which key, is the adapter's to say. The use cases only
 * hold a `SealedSecret` and hand it back, and know of keys only that each
 * sealed secret says which version of the key sealed it, and that the
 * cipher seals with one version now (`sealingVersion`): what re-encrypting
 * an environment's secrets under the key now in use asks
 * (`Secrets.reseal`). Two failures are typed, and neither carries any of a
 * secret:
 *
 * - `SecretsKeyUnavailable`: the key could not be read now. Asking again
 *   may work. It is never "no secret": nothing is written unencrypted, and
 *   nothing is verified or signed as if no secret were set.
 * - `SecretUnreadable`: these bytes do not decrypt here. Not transient: the
 *   row was altered, moved, or encrypted under a key that is gone. The
 *   secret has to be set again (a source's) or rolled (a destination's).
 */
import { Context, type Effect, Schema } from "effect";
import type { SealedSecret, SecretAddress } from "../domain/SecretRecord.ts";
import { SecretKind } from "../domain/SecretRecord.ts";
import type { SigningSecret } from "../domain/SigningSecret.ts";

/** The key secrets are encrypted with could not be read. Try again. */
export class SecretsKeyUnavailable extends Schema.TaggedError<SecretsKeyUnavailable>()(
  "SecretsKeyUnavailable",
  { message: Schema.String },
) {}

/** A stored secret does not decrypt. */
export class SecretUnreadable extends Schema.TaggedError<SecretUnreadable>()(
  "SecretUnreadable",
  { kind: SecretKind, name: Schema.String },
) {}

export class Cipher extends Context.Service<
  Cipher,
  {
    readonly encrypt: (
      address: SecretAddress,
      secret: SigningSecret,
    ) => Effect.Effect<SealedSecret, SecretsKeyUnavailable>;
    readonly decrypt: (
      address: SecretAddress,
      sealed: SealedSecret,
    ) => Effect.Effect<SigningSecret, SecretsKeyUnavailable | SecretUnreadable>;
    /**
     * The version of the key `encrypt` seals with now. A sealed secret
     * whose `keyVersion` is another is one to re-encrypt.
     */
    readonly sealingVersion: number;
  }
>()("@durablehooks/signatures/application/Cipher") {}
