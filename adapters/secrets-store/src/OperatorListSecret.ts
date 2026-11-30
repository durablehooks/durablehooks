/**
 * The operators' list as a piece of the stack: one secret in Cloudflare's
 * Secrets Store, `DURABLEHOOKS_OPERATORS`, bound to each Worker that asks
 * who is an operator. The admin Worker asks on every request; the API
 * Worker asks when someone signs up, since an operator's address may.
 *
 * On a deployed stage this stack does not own the secret. The bootstrap
 * stack (`bootstrap/`) does: whoever runs the service sets the list by
 * running it, from the shell, with `bun run bootstrap`. This stack looks the
 * secret up and binds it, and nothing else: the list is in no file and no
 * CI secret, and changing it needs no deploy of this stack. A deploy that
 * finds no store, or no such secret in it, stops and says to run the
 * bootstrap, rather than deploy with nobody, or anybody, as an operator.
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
import { RuntimeContext } from "alchemy";
import { Config, ConfigProvider, Effect, Redacted } from "effect";
import * as AccountSecret from "./AccountSecret.ts";
import * as CachedOperatorList from "./CachedOperatorList.ts";
import { secretName } from "./OperatorListSecretName.ts";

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
  Effect.orDie,
  Effect.map((list) => Redacted.make(list)),
);

/**
 * Which secret this stack binds: looked up when deployed, made from
 * `localList` locally (`AccountSecret`). Both Workers declare it; Alchemy
 * keeps the first.
 */
const declared = AccountSecret.declare({
  name: secretName,
  what: "the list of the control plane's operators.",
  howToMake: [
    "Make it with the bootstrap stack, from the shell, with the operators' addresses separated by commas, then deploy again:",
    `  ${secretName}=you@example.com bun run bootstrap`,
    'See "Setting it up, once" in CONTRIBUTING.md.',
  ],
  localValue: localList,
  // The name it had before there was a second secret, so a local stage's
  // state is unchanged.
  localStore: "OperatorsStore",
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
