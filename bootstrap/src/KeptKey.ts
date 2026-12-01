/**
 * A key the bootstrap stack keeps: 32 random bytes, in hexadecimal, made
 * once and kept in this stack's state from then on. It is one version of
 * the secrets key (`SecretsKey.ts` declares one per line of the keyring).
 *
 * It replaces Alchemy's `Random`, which generates its value the same way
 * but cannot be given one: after a lost state, `Random` could only make a
 * new key, and every secret stored under the old one would be lost. This
 * resource can be given the key back from its offline copy:
 *
 * - State holds a key: it is kept, whatever else is said. Nothing a later
 *   run does changes it.
 * - State holds none, and a key is given to restore: that key is kept.
 * - State holds none, and none is given: 32 random bytes are generated.
 * - State holds a key, and a different one is given to restore: the run
 *   stops while it is planned, before anything is applied, and changes
 *   nothing (`KeyMismatch`). The same key given again changes nothing.
 *
 * A restore is checked before it gets here (the key is a key, and its
 * fingerprint is the one saved with it: `Restore.ts`). The key itself is
 * never logged, and the refusal names the resource, never a key.
 */
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Effect, Redacted, Schema } from "effect";
import { Hex } from "effect/encoding";

export interface KeptKeyProps {
  /**
   * The key to keep if state holds none, from an offline copy: 64
   * hexadecimal characters. Left out, a state with no key generates one.
   */
  readonly restore?: Redacted.Redacted<string> | undefined;
}

export type KeptKey = Resource<
  "Durablehooks.KeptKey",
  KeptKeyProps,
  { readonly key: Redacted.Redacted<string> }
>;

export const KeptKey = Resource<KeptKey>("Durablehooks.KeptKey");

/** State holds a key, and another was given to restore. */
export class KeyMismatch extends Schema.TaggedError<KeyMismatch>()(
  "KeyMismatch",
  { message: Schema.String },
) {}

/** How many random bytes a key is: AES-256's key length. */
const keyBytes = 32;

const mismatch = (id: string) =>
  new KeyMismatch({
    message: [
      `${id} already holds a key in the bootstrap's state, and the key given to restore it is a different one.`,
      "A key in state is never replaced: every secret stored under it would be lost. Nothing was changed.",
      "If the copy is the right one, the state is not the one it was taken from; compare their fingerprints (bun run bootstrap:key).",
    ].join("\n"),
  });

/** The key `state` holds and the key `restore` gives disagree. */
const disagree = (
  kept: Redacted.Redacted<string> | undefined,
  restore: Redacted.Redacted<string> | undefined,
) =>
  kept !== undefined &&
  restore !== undefined &&
  Redacted.value(kept).toLowerCase() !== Redacted.value(restore).toLowerCase();

/** 32 random bytes, in lower-case hexadecimal. */
const generate = Effect.sync(() => {
  const bytes = new Uint8Array(keyBytes);
  crypto.getRandomValues(bytes);
  return Redacted.make(Hex.encode(bytes));
});

export const KeptKeyProvider = () =>
  Provider.succeed(KeptKey, {
    // Refused while the plan is made, so nothing else is applied first.
    diff: ({ id, news, output }) =>
      Effect.gen(function* () {
        if (!isResolved(news)) {
          return undefined;
        }
        if (disagree(output?.key, news.restore)) {
          return yield* mismatch(id);
        }
        return undefined;
      }),
    reconcile: ({ id, news, output }) =>
      Effect.gen(function* () {
        // Observe: there is nothing remote; state's key is the key.
        if (output?.key !== undefined) {
          if (disagree(output.key, news.restore)) {
            return yield* mismatch(id);
          }
          return output;
        }
        // Ensure: the key given back, or a new one.
        if (news.restore !== undefined) {
          return {
            key: Redacted.make(Redacted.value(news.restore).toLowerCase()),
          };
        }
        return { key: yield* generate };
      }),
    // Deleting it forgets the key, which is what retiring a version means;
    // its offline copy is the only one left.
    delete: () => Effect.void,
    read: ({ output }) => Effect.succeed(output),
    // Nothing remote to list.
    list: () => Effect.succeed([]),
  });
