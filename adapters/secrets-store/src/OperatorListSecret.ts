/**
 * The operators' list as a piece of the stack: one secret in Cloudflare's
 * Secrets Store, `DURABLEHOOKS_OPERATORS`, bound to each Worker that asks
 * who is an operator. The admin Worker asks on every request; the API
 * Worker asks when someone signs up, since an operator's address may.
 *
 * On a deployed stage the stack does not own the secret. Whoever runs the
 * service creates it once in the account's store and edits it there, in the
 * Cloudflare dashboard or with wrangler. The stack looks it up and binds it,
 * and nothing else: the list is in no file and no CI secret, and changing
 * it needs no deploy. A deploy that finds no store, or no such secret in
 * it, stops and says how to create it, rather than deploy with nobody, or
 * anybody, as an operator.
 *
 * Locally (`alchemy dev`, the integration tests, the end-to-end stacks)
 * there is no account to look in, so the stack makes the store and the
 * secret itself, in Alchemy's simulator, from `DURABLEHOOKS_OPERATORS` in
 * the environment the stack is started from (unset is empty: nobody). The
 * Workers bind and read it exactly as a deployed Worker does. Which of the
 * two is Alchemy's own decision: local exactly when its providers are
 * (`AlchemyContext.dev`), whatever the stage is called. A stage deployed to
 * an account, a throwaway one included, looks the secret up as `prod` does.
 *
 * It is an adapter, rather than a module of either Worker, because two
 * Workers bind it and apps do not import each other: as `adapters/d1`'s
 * `ControlDatabaseResource` is the one control database both bind, this is
 * the one secret, and it implements tenancy's `OperatorList` port. A
 * Secrets Store binding can only read, so no Worker can change the list.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContext, RuntimeContext } from "alchemy";
import * as Output from "alchemy/Output";
import { findProvider } from "alchemy/Provider";
import { Config, ConfigProvider, Effect, Option, Redacted } from "effect";
import * as CachedOperatorList from "./CachedOperatorList.ts";

/**
 * The secret's name in the store, and the name each Worker has it bound
 * under: Alchemy binds a secret it looked up under the name it was looked
 * up by, so the two are one name on every stage.
 */
export const secretName = "DURABLEHOOKS_OPERATORS";

/** The name Cloudflare gives an account's store. An account has one. */
const storeName = "default_secrets_store";

/** The wrangler command that creates the secret in a store. */
const createCommand = (storeId: string) =>
  `bunx wrangler secrets-store secret create ${storeId} --name ${secretName} --scopes workers --remote`;

const noStore = [
  `This account has no Secrets Store, so it has no ${secretName} secret: the list of the control plane's operators.`,
  "Create the store and the secret once, then deploy again:",
  `  bunx wrangler secrets-store store create ${storeName} --remote`,
  "  bunx wrangler secrets-store store list --remote    # the store's id",
  `  ${createCommand("<store-id>")}`,
  "wrangler asks for the value: the operators' addresses, separated by commas.",
].join("\n");

const noSecret = (storeId: string) =>
  [
    `The account's Secrets Store (${storeId}) has no secret named ${secretName}: the list of the control plane's operators.`,
    "Create it once, then deploy again:",
    `  ${createCommand(storeId)}`,
    "wrangler asks for the value: the operators' addresses, separated by commas.",
  ].join("\n");

/**
 * The account's store, found while the stack is planned, with the secret
 * checked to be in it. Alchemy's own lookup of a missing secret stops the
 * deploy too, but names neither what is missing nor how to make it; this
 * asks the same providers first, and stops with both.
 */
const accountStoreId = Output.fromEffect(
  Effect.gen(function* () {
    const stores = yield* findProvider(Cloudflare.SecretsStore.Store, "live");
    const secrets = yield* findProvider(Cloudflare.SecretsStore.Secret, "live");
    if (stores.lookup === undefined || secrets.lookup === undefined) {
      return yield* Effect.die(
        new Error("Alchemy can no longer look up a Secrets Store secret."),
      );
    }
    const store = yield* stores.lookup({ name: storeName });
    if (store === undefined) {
      return yield* Effect.die(new Error(noStore));
    }
    const secret = yield* secrets.lookup({
      storeId: store.storeId,
      name: secretName,
    });
    if (secret === undefined) {
      return yield* Effect.die(new Error(noSecret(store.storeId)));
    }
    return store.storeId;
  }).pipe(Effect.orDie),
);

/** The secret on a deployed stage: looked up, never created or changed. */
const lookedUp = Cloudflare.SecretsStore.Secret.lookup({
  storeId: accountStoreId,
  name: secretName,
});

/**
 * The list a local stack starts with, from the environment of the process
 * that plans it. Read past the Worker's own configuration, which would also
 * bind it to the Worker as plain text, under the secret's own name.
 *
 * The provider is made anew for each read: `ConfigProvider.fromEnv()` keeps
 * the environment as it found it on its first read, so one made once would
 * seed every later deploy in the same process with the first one's list.
 * The integration tests deploy the stack once per file, in one process,
 * each file with its own list.
 */
const localList = Effect.gen(function* () {
  return yield* Config.String(secretName).pipe(Config.withDefault(""));
}).pipe(
  Effect.provideServiceEffect(
    ConfigProvider.ConfigProvider,
    Effect.sync(() => ConfigProvider.fromEnv()),
  ),
);

/**
 * The secret on a local stack: a store and a secret of the stack's own, in
 * the simulator. Both Workers declare it; Alchemy keeps the first.
 */
const managed = Effect.gen(function* () {
  const store = yield* Cloudflare.SecretsStore.Store("OperatorsStore");
  return yield* Cloudflare.SecretsStore.Secret(secretName, {
    store,
    name: secretName,
    value: Redacted.make(yield* localList),
  });
});

/**
 * Which secret this stack binds. While a deployed Worker runs there is no
 * `AlchemyContext`, and the lookup, which is inert there, stands in: a
 * running Worker only needs the name the secret is bound under, which is
 * the same either way.
 */
const declared = Effect.gen(function* () {
  const context = yield* Effect.serviceOption(AlchemyContext);
  return Option.exists(context, (alchemy) => alchemy.dev)
    ? yield* managed
    : lookedUp;
});

/**
 * Binds the list to the Worker being constructed and gives it as
 * `OperatorList`, kept for 30 seconds at a time (`CachedOperatorList`). For
 * a Worker's outer Effect, with `Cloudflare.SecretsStore.ReadSecretBinding`
 * provided, so the cache lasts as long as the isolate.
 */
export const bind = Effect.gen(function* () {
  const secret = yield* Cloudflare.SecretsStore.ReadSecret(yield* declared);
  return yield* CachedOperatorList.make(
    secret.pipe(
      Effect.map(Redacted.value),
      Effect.provide(RuntimeContext.phantom),
    ),
  );
});
