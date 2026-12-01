/**
 * One secret of the account's Secrets Store as a piece of the stack: looked
 * up on a deployed stage, made in the simulator on a local one. The
 * operators' list (`OperatorListSecret`) and the key secrets are encrypted
 * with (`SecretsKeySecret`) are both declared through here.
 *
 * On a deployed stage this stack does not own the secret: the bootstrap
 * stack (`bootstrap/`) makes it. This stack looks it up while it is planned,
 * and stops with what is missing and how to make it rather than deploy a
 * Worker bound to nothing. Alchemy's own lookup of a missing secret stops the
 * deploy too, but names neither; this asks the same providers first.
 *
 * Locally (`alchemy dev`, the integration tests, the end-to-end stacks)
 * there is no account to look in, so the stack makes the store and the
 * secret itself, in Alchemy's simulator, with the value it is given. The
 * Workers bind and read it exactly as a deployed Worker does. Which of the
 * two is Alchemy's own decision: local exactly when its providers are
 * (`AlchemyContext.dev`), whatever the stage is called. A stage deployed to
 * an account, a throwaway one included, looks the secret up as `prod` does.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { AlchemyContext } from "alchemy";
import * as Output from "alchemy/Output";
import { findProvider } from "alchemy/Provider";
import { Effect, Option, type Redacted } from "effect";
import { storeName } from "./OperatorListSecretName.ts";

/**
 * The secret this stack binds, under `name`, on a deployed stage or a
 * local one. While a deployed Worker runs there is no `AlchemyContext`, and
 * the lookup, which is inert there, stands in: a running Worker only needs
 * the name the secret is bound under, which is the same either way.
 */
export const declare = (options: {
  /** The secret's name in the store, and the name it is bound under. */
  readonly name: string;
  /** The lines that say what the secret is, for a deploy that cannot find it. */
  readonly what: string;
  /** The lines that say how to make it, for the same. */
  readonly howToMake: ReadonlyArray<string>;
  /** The value a local stack makes it with. */
  readonly localValue: Effect.Effect<Redacted.Redacted<string>>;
  /**
   * The logical name of the store a local stack puts it in. An account has
   * one store, but a local stack gives each secret one of its own: Alchemy
   * seeds the simulator's secrets in parallel, and two written into one
   * store at once fail on its file's lock (`SQLITE_BUSY`). Each Worker
   * that binds the secret declares the store; Alchemy keeps the first.
   */
  readonly localStore: string;
}) => {
  const noStore = [
    `The account has no Secrets Store named ${storeName}, so it has no ${options.name} secret: ${options.what}`,
    "`bun alchemy state bootstrap --backend cloudflare` makes the store.",
    ...options.howToMake,
  ].join("\n");

  const noSecret = (storeId: string) =>
    [
      `The account's Secrets Store (${storeId}) has no secret named ${options.name}: ${options.what}`,
      ...options.howToMake,
    ].join("\n");

  /** The account's store, found while planning, the secret checked in it. */
  const accountStoreId = Output.fromEffect(
    Effect.gen(function* () {
      const stores = yield* findProvider(Cloudflare.SecretsStore.Store, "live");
      const secrets = yield* findProvider(
        Cloudflare.SecretsStore.Secret,
        "live",
      );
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
        name: options.name,
      });
      if (secret === undefined) {
        return yield* Effect.die(new Error(noSecret(store.storeId)));
      }
      return store.storeId;
    }).pipe(Effect.orDie),
  );

  /** On a deployed stage: looked up, never created or changed. */
  const lookedUp = Cloudflare.SecretsStore.Secret.lookup({
    storeId: accountStoreId,
    name: options.name,
  });

  /** On a local stack: a secret of the stack's own, in the simulator. */
  const managed = Effect.gen(function* () {
    const store = yield* Cloudflare.SecretsStore.Store(options.localStore);
    return yield* Cloudflare.SecretsStore.Secret(options.name, {
      store,
      name: options.name,
      value: yield* options.localValue,
    });
  });

  return Effect.gen(function* () {
    const context = yield* Effect.serviceOption(AlchemyContext);
    return Option.exists(context, (alchemy) => alchemy.dev)
      ? yield* managed
      : lookedUp;
  });
};
