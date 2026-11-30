/**
 * The key every environment's secrets are encrypted with, as a piece of the
 * stack: one secret in Cloudflare's Secrets Store, `DURABLEHOOKS_SECRETS_KEY`,
 * bound read-only to the environment Worker, where the objects run, and to
 * no other Worker. Nothing else needs it: secrets are encrypted and
 * decrypted only inside an environment's object.
 *
 * On a deployed stage this stack does not own it. The bootstrap stack
 * (`bootstrap/`) makes it, once: 32 random bytes it generates and keeps in
 * its state, never replaced, since a new key would leave every stored
 * secret unreadable. This stack looks it up and binds it (`AccountSecret`),
 * and a deploy that cannot find it stops and says to run the bootstrap.
 *
 * Locally the stack makes it in the simulator, as it does the operators'
 * list: from `DURABLEHOOKS_SECRETS_KEY` in the environment the stack is
 * started from, if set, else a fixed development key
 * (`SecretsKeyValue.developmentKey`), so no variable has to be set for
 * `alchemy dev` or the tests. A deployed stage never reads either.
 *
 * It is an adapter of its own kind, beside the operators' list, because it
 * is one: a value in the account's Secrets Store, read by a Worker. The
 * cipher that uses it is here too (`AeadCipher`), so the key's bytes never
 * leave this package: the object is given a `Cipher`, not a key.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy";
import { Config, ConfigProvider, Effect, Option, Redacted } from "effect";
import * as AccountSecret from "./AccountSecret.ts";
import * as CachedSecretsKey from "./CachedSecretsKey.ts";
import { secretName } from "./SecretsKeySecretName.ts";
import * as SecretsKeyValue from "./SecretsKeyValue.ts";

/**
 * The key a local stack is made with: `DURABLEHOOKS_SECRETS_KEY` if the
 * process that plans it sets one, else the development key. Read past the
 * Worker's own configuration, which would bind it as plain text, and with a
 * provider made anew for each read, as the operators' list is.
 */
const localKey = Effect.gen(function* () {
  const text = yield* Config.String(secretName).pipe(
    Config.withDefault(SecretsKeyValue.developmentKey),
  );
  if (Option.isNone(SecretsKeyValue.decode(text))) {
    return yield* Effect.die(
      new Error(
        `${secretName} must be 32 bytes written in hexadecimal (64 characters), such as the output of \`openssl rand -hex 32\`. Unset, a local stack uses a development key.`,
      ),
    );
  }
  return Redacted.make(text);
}).pipe(
  Effect.provideServiceEffect(
    ConfigProvider.ConfigProvider,
    Effect.sync(() => ConfigProvider.fromEnv()),
  ),
  Effect.orDie,
);

const declared = AccountSecret.declare({
  name: secretName,
  what: "the key every environment's secrets are encrypted with.",
  howToMake: [
    "Make it with the bootstrap stack, which generates it once and keeps it, then deploy again:",
    "  DURABLEHOOKS_OPERATORS=<the operators' addresses, as they are> bun run bootstrap",
    'See "Setting it up, once" in CONTRIBUTING.md.',
  ],
  localValue: localKey,
  localStore: "SecretsKeyStore",
});

/**
 * Binds the key to the Worker being constructed, and gives the effect that
 * reads it: once, then kept as long as what was constructed lives
 * (`CachedSecretsKey`): for the environment object, the instance.
 * For the outer Effect of the environment object, with
 * `Cloudflare.SecretsStore.ReadSecretBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const secret = yield* Cloudflare.SecretsStore.ReadSecret(yield* declared);
  return yield* CachedSecretsKey.make(
    secret.pipe(
      Effect.map(Redacted.value),
      Effect.provide(RuntimeContext.phantom),
    ),
  );
});
