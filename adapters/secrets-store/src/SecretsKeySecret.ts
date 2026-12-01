/**
 * The keys every environment's secrets are encrypted with, as a piece of
 * the stack: one secret in Cloudflare's Secrets Store per version the
 * keyring binds (`SecretsKeyring`: every `sealing` and `reading` line),
 * named by `secretNameOf`, each bound read-only to the environment Worker,
 * where the objects run, and to no other Worker. Nothing else needs them:
 * secrets are encrypted and decrypted only inside an environment's object.
 *
 * On a deployed stage this stack does not own them. The bootstrap stack
 * (`bootstrap/`) makes each, once, and keeps it (docs/signatures.md, "The
 * secrets key's life"). This stack looks each up and binds it
 * (`AccountSecret`), and a deploy that cannot find one stops, naming it and
 * saying to run the bootstrap.
 *
 * Locally the stack makes each in the simulator, as it does the operators'
 * list, each in a store of its own: from the variable of the version's own
 * name in the environment the stack is started from
 * (`DURABLEHOOKS_SECRETS_KEY`, `DURABLEHOOKS_SECRETS_KEY_2`), if set, else
 * that version's fixed development key (`SecretsKeyValue.developmentKey`),
 * so no variable has to be set for `alchemy dev` or the tests. A deployed
 * stage never reads either.
 *
 * Which keyring is bound is read here too, in the Worker's outer Effect, so
 * the running Worker knows the keyring it was planned with: the keyring in
 * code, unless a local stack is given another in
 * `DURABLEHOOKS_SECRETS_KEYRING` (`SecretsKeyring.setting`), which
 * `alchemy.run.ts` refuses anywhere else.
 *
 * It is an adapter of its own kind, beside the operators' list, because it
 * is one: values in the account's Secrets Store, read by a Worker. The
 * cipher that uses them is here too (`AeadCipher`), so the keys' bytes
 * never leave this package: the object is given a `Cipher`, not a key.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy";
import { Config, ConfigProvider, Effect, Option, Redacted } from "effect";
import * as AccountSecret from "./AccountSecret.ts";
import * as CachedSecretsKey from "./CachedSecretsKey.ts";
import * as SecretsKeyring from "./SecretsKeyring.ts";
import type { KeyRead, SecretsKeys } from "./SecretsKeys.ts";
import { secretNameOf } from "./SecretsKeySecretName.ts";
import * as SecretsKeyValue from "./SecretsKeyValue.ts";

/**
 * The keyring a local stack was given instead of the one in code, if any.
 * Read through the Worker's own configuration, so what the stack was
 * planned with is bound to the Worker and read back when it runs.
 */
export const keyringOverride = Config.schema(
  SecretsKeyring.KeyringFromString,
  SecretsKeyring.setting,
).pipe(Config.option);

/**
 * The key a local stack makes a version's secret with: the variable of its
 * name if the process that plans it sets one, else the version's
 * development key. Read past the Worker's own configuration, which would
 * bind it as plain text, and with a provider made anew for each read, as
 * the operators' list is.
 */
const localKey = (version: number) => {
  const name = secretNameOf(version);
  return Effect.gen(function* () {
    const text = yield* Config.String(name).pipe(
      Config.withDefault(SecretsKeyValue.developmentKey(version)),
    );
    if (Option.isNone(SecretsKeyValue.decode(text))) {
      return yield* Effect.die(
        new Error(
          `${name} must be 32 bytes written in hexadecimal (64 characters), such as the output of \`openssl rand -hex 32\`. Unset, a local stack uses a development key.`,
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
};

/** One version's secret, looked up when deployed, made when local. */
const declared = (version: number) => {
  const name = secretNameOf(version);
  return AccountSecret.declare({
    name,
    what: `version ${version} of the key environments' secrets are encrypted with.`,
    howToMake: [
      "Make it with the bootstrap stack, which keeps a key for every line of the keyring, then deploy again:",
      "  DURABLEHOOKS_OPERATORS=<the operators' addresses, as they are> bun run bootstrap",
      'See "Setting it up, once" in CONTRIBUTING.md, and "The secrets key\'s life" in docs/signatures.md.',
    ],
    localValue: localKey(version),
    // A store of its own per version: two secrets seeded into one local
    // store at once fail on its lock.
    localStore: version === 1 ? "SecretsKeyStore" : `SecretsKeyStore${version}`,
  });
};

/**
 * Binds every version the keyring binds to the Worker being constructed,
 * and gives the reads of them: each once, then kept as long as what was
 * constructed lives (`CachedSecretsKey`): for the environment object, the
 * instance. For the outer Effect of the environment object, with
 * `Cloudflare.SecretsStore.ReadSecretBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const keyring = Option.getOrElse(
    yield* keyringOverride.pipe(Effect.orDie),
    () => SecretsKeyring.keyring,
  );
  const reads = new Map<number, KeyRead>();
  for (const version of SecretsKeyring.boundOf(keyring)) {
    const secret = yield* Cloudflare.SecretsStore.ReadSecret(
      yield* declared(version),
    );
    reads.set(
      version,
      yield* CachedSecretsKey.make(
        secretNameOf(version),
        secret.pipe(
          Effect.map(Redacted.value),
          Effect.provide(RuntimeContext.phantom),
        ),
      ),
    );
  }
  return {
    sealing: SecretsKeyring.sealingOf(keyring),
    reads,
  } satisfies SecretsKeys;
});
