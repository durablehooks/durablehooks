/**
 * The keys every environment's secrets are encrypted with, as the
 * bootstrap stack makes them: for each line of the keyring
 * (`SecretsKeyring`), a key it keeps (`KeptKey`: 32 random bytes made once,
 * or given back from an offline copy) and the account's Secrets Store
 * secret that holds it (`secretNameOf`), where the environment Worker looks
 * it up (`SecretsKeySecret`). Keys are written in hexadecimal, which is how
 * the Worker reads them (`SecretsKeyValue`). Cloudflare never shows a
 * secret back, so the bootstrap's state and the offline copy
 * (`bun run bootstrap:key`) are the only other copies.
 *
 * Replacing a key would leave every secret stored under it unreadable, so
 * three things stand in the way of anything that would:
 *
 * - A `sealing` or `reading` key and its secret are protected
 *   (`RemovalPolicy.protect`): a plan that would delete or replace either
 *   stops before anything is applied.
 * - A kept key is never replaced by a change of its own, and refuses a
 *   different key given to restore it (`KeptKey`).
 * - The secret is never adopted, `--adopt` included, except in a restore:
 *   if the state were lost, the store's secret would be someone else's to
 *   this stack, and the run stops (`OwnedBySomeoneElse`) rather than write
 *   a new key over it. A restore takes it over, writing the key the copy
 *   gave, which the store's secret either holds already or has lost.
 *
 * A `retiring` line is declared with the removal policy `destroy` instead,
 * which its run writes to the state; the run after its line is deleted
 * deletes the secret and forgets the key. Two runs, on purpose: deleting
 * the line of a protected key stops the run.
 *
 * In a restore, the secret's comment says when it was restored. A changed
 * comment is a change Alchemy applies, and applying one writes the
 * secret's value again (`Secret`'s provider patches the value, or makes the
 * secret if the store lost it), so the store holds the restored key
 * whether its secret was deleted, overwritten, or never lost. The next
 * ordinary run puts the comment back, which writes the same value again.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { storeName } from "@durablehooks/secrets-store/OperatorListSecretName";
import type {
  Keyring,
  KeyState,
} from "@durablehooks/secrets-store/SecretsKeyring";
import { secretNameOf } from "@durablehooks/secrets-store/SecretsKeySecretName";
import * as Alchemy from "alchemy";
import { DateTime, Effect, type Redacted } from "effect";
import { KeptKey } from "./KeptKey.ts";

/** The logical name of a version's kept key, in this stack's state. */
export const keptKeyId = (version: number) => `SecretsKeyValue${version}`;

/** The logical name of a version's Secrets Store secret. */
export const secretId = (version: number) => `SecretsKey${version}`;

/** What becomes of a version's key and secret if its line is deleted. */
export const policyOf = (state: KeyState): "protect" | "destroy" =>
  state === "retiring" ? "destroy" : "protect";

const withPolicy = (state: KeyState) =>
  policyOf(state) === "destroy"
    ? Alchemy.RemovalPolicy.destroy()
    : Alchemy.RemovalPolicy.protect();

/** The keys to restore, by version: none on an ordinary run. */
export type Restores = ReadonlyMap<number, Redacted.Redacted<string>>;

/**
 * The kept key of every line, each under its line's policy: the part of
 * the declaration that needs no account, which the tests apply.
 */
export const keptKeys = (keyring: Keyring, restores: Restores) =>
  Effect.forEach(keyring, (line) =>
    KeptKey(keptKeyId(line.version), {
      restore: restores.get(line.version),
    }).pipe(withPolicy(line.state)),
  );

const commentOf = (
  version: number,
  state: KeyState,
  restoredAt: DateTime.Utc | undefined,
) =>
  [
    `Version ${version} of the key environments' secrets are encrypted with, ${state}.`,
    "Kept by the bootstrap stack (bun run bootstrap): never change or delete it here, or every secret stored under it is lost.",
    ...(restoredAt === undefined
      ? []
      : [
          `Restored from its offline copy at ${DateTime.formatIso(restoredAt)}.`,
        ]),
  ].join(" ");

/** Every line's key, and the secret that holds it. */
export const secretsKeys = (keyring: Keyring, restores: Restores) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    return yield* Effect.forEach(keyring, (line) =>
      Effect.gen(function* () {
        const restoring = restores.has(line.version);
        const kept = yield* KeptKey(keptKeyId(line.version), {
          restore: restores.get(line.version),
        });
        return yield* Cloudflare.SecretsStore.Secret(secretId(line.version), {
          store: Cloudflare.SecretsStore.Store.lookup({ name: storeName }),
          name: secretNameOf(line.version),
          value: kept.key,
          scopes: ["workers"],
          comment: commentOf(
            line.version,
            line.state,
            restoring ? now : undefined,
          ),
        }).pipe(Alchemy.AdoptPolicy.adopt(restoring));
      }).pipe(withPolicy(line.state)),
    );
  });
