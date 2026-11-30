/**
 * The key every environment's secrets are encrypted with, as the bootstrap
 * stack makes it: 32 random bytes, generated once and kept, put in the
 * account's Secrets Store as `DURABLEHOOKS_SECRETS_KEY`, where the
 * environment Worker looks it up (`SecretsKeySecret`).
 *
 * The bytes come from `Alchemy.Random`, which generates its value the first
 * time it is applied and keeps it in this stack's state from then on:
 * nothing about a later run changes it, and no one has to give it. It is
 * written in hexadecimal, which is how the Worker reads it
 * (`SecretsKeyValue`). Cloudflare never shows a secret back, so the state
 * is the only other copy.
 *
 * Replacing it would leave every stored secret unreadable, so three things
 * stand in the way of anything that would:
 *
 * - The stack protects every resource (`RemovalPolicy.protect`): a plan
 *   that would delete or replace either stops before anything is applied.
 * - `Random` is never replaced by a change of its own; only losing this
 *   stack's state would make a new one.
 * - The secret is never adopted, `--adopt` included: if the state were
 *   lost, the store's secret would be someone else's to this stack, and the
 *   run stops (`OwnedBySomeoneElse`) rather than write a new key over it.
 *   The same stops a run in an account where the key was made by hand.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { storeName } from "@durablehooks/secrets-store/OperatorListSecretName";
import {
  keyBytes,
  secretName,
} from "@durablehooks/secrets-store/SecretsKeySecretName";
import * as Alchemy from "alchemy";
import { Effect } from "effect";

/** The logical name of the random value, kept in this stack's state. */
export const randomId = "SecretsKeyValue";

/** The key: generated once, then put in the store, never adopted. */
export const secretsKey = Effect.gen(function* () {
  const key = yield* Alchemy.Random(randomId, { bytes: keyBytes });
  return yield* Cloudflare.SecretsStore.Secret("SecretsKey", {
    store: Cloudflare.SecretsStore.Store.lookup({ name: storeName }),
    name: secretName,
    value: key.text,
    scopes: ["workers"],
    comment:
      "The key every environment's secrets are encrypted with. Made once by the bootstrap stack: never change or delete it, or every stored secret is lost.",
  }).pipe(Alchemy.AdoptPolicy.adopt(false));
});
