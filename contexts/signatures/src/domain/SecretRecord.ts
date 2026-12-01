/**
 * A secret as an environment keeps it: what is known of it without
 * decrypting it, and the sealed bytes beside that.
 *
 * Two kinds are kept. A `source`'s secret is a provider's, pasted by a
 * person, which a webhook from that source is checked with. A
 * `destination`'s is ours, made the first time it is needed, which every
 * delivery to that destination is signed with. Both are kept by name, the
 * name routing gives the source or destination, and in versions: rolling a
 * secret adds a version, and the one it replaces stays accepted for a while
 * beside it (`acceptedUntil`).
 *
 * The record is plain data: it never holds a secret, only its last four
 * characters, so it can be listed, logged and sent anywhere.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Schema } from "effect";
import type { Standing } from "./KeyLabel.ts";

/** Whose secret it is: a source's (a provider's) or a destination's (ours). */
export const SecretKind = Schema.Literals(["source", "destination"]);
export type SecretKind = typeof SecretKind.Type;

export class SecretRecord extends Schema.Class<SecretRecord>(
  "@durablehooks/signatures/SecretRecord",
)({
  kind: SecretKind,
  /** The source's or the destination's name in routing. */
  name: Schema.String,
  /** Counts up from 1 for each secret set under this kind and name. */
  version: Schema.Int,
  /** What is shown in its place (`SigningSecret.lastFour`). */
  lastFour: Schema.String,
  setAt: Schema.DateTimeUtc,
  /**
   * Who set it, as the caller said: a person's identifier, an API key's,
   * or a word for the service itself. A label, never checked against
   * anything.
   */
  setBy: Schema.String,
  /**
   * When it stops being accepted: `null` for the current secret, a time
   * for a previous one kept beside it while a secret is rolled.
   */
  acceptedUntil: Schema.NullOr(Schema.DateTimeUtc),
}) {
  /** Current, or a previous one still accepted. */
  get standing(): Standing {
    return this.acceptedUntil === null ? "current" : "previous";
  }

  /** Whether it is accepted at `at`: until its end, and not at it. */
  acceptedAt(at: DateTime.Utc): boolean {
    return (
      this.acceptedUntil === null ||
      DateTime.isGreaterThan(this.acceptedUntil, at)
    );
  }
}

/**
 * A secret encrypted: the ciphertext with its tag, the nonce it was
 * encrypted with, and which version of the key encrypted it. Only a
 * `Cipher` makes or reads one.
 */
export interface SealedSecret {
  readonly ciphertext: Uint8Array;
  readonly nonce: Uint8Array;
  readonly keyVersion: number;
}

/** A record with its sealed secret, as storage holds the two together. */
export interface StoredSecret {
  readonly record: SecretRecord;
  readonly sealed: SealedSecret;
}

/**
 * Where a sealed secret belongs. A `Cipher` binds a secret to all four, so
 * sealed bytes copied to another environment, another name, another kind
 * or another version do not decrypt.
 */
export interface SecretAddress {
  readonly environmentId: EnvironmentId;
  readonly kind: SecretKind;
  readonly name: string;
  readonly version: number;
}
