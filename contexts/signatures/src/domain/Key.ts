/**
 * A secret made ready for a pattern: the bytes the pattern checks with,
 * and how a person knows which secret it was.
 *
 * A pattern makes one from a secret (`Pattern.key`), since how a secret's
 * text becomes bytes is the pattern's to say: Stripe and GitHub use the
 * text as it is, Standard Webhooks the base64 after `whsec_`. Keys are
 * given to `verify` and `sign` in order, the current secret first.
 */
import type { Redacted } from "effect";
import type { KeyLabel } from "./KeyLabel.ts";

export interface Key {
  readonly label: KeyLabel;
  /** Never empty: a pattern refuses a secret that would make no bytes. */
  readonly bytes: Redacted.Redacted<Uint8Array>;
}
