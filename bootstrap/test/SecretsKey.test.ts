/**
 * The secrets key the bootstrap makes: what Alchemy's `Random` generates is
 * a key the environment Worker reads (32 bytes, in hexadecimal), it is kept
 * once generated, and it is never the development key. What applying it to an account does cannot be checked
 * without one (the bootstrap is never run by a test), so this checks the
 * provider's own code and the names.
 */
import { describe, expect, test } from "bun:test";
import * as SecretsKeyValue from "@durablehooks/secrets-store/SecretsKeyValue";
import { Random, RandomProvider } from "alchemy/Random";
import { findProvider } from "alchemy/Provider";
import { Effect, Option, Redacted } from "effect";
import { randomId } from "../src/SecretsKey.ts";

/** Runs `Random`'s provider as the engine would, given what state holds. */
const reconcile = (output: { text: Redacted.Redacted<string> } | undefined) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const provider = yield* findProvider(Random);
      return yield* provider.reconcile({
        id: randomId,
        news: { bytes: 32 },
        output,
      } as unknown as Parameters<typeof provider.reconcile>[0]);
    }).pipe(Effect.provide(RandomProvider())) as Effect.Effect<{
      text: Redacted.Redacted<string>;
    }>,
  );

describe("the secrets key", () => {
  test("is generated as a key the environment Worker reads", async () => {
    const made = await reconcile(undefined);
    const bytes = SecretsKeyValue.decode(Redacted.value(made.text));
    expect(Option.getOrThrow(bytes).length).toBe(32);
  });

  test("is generated anew only when nothing is kept: a kept one stays", async () => {
    const first = await reconcile(undefined);
    const second = await reconcile(undefined);
    const kept = await reconcile(first);

    expect(Redacted.value(second.text)).not.toBe(Redacted.value(first.text));
    expect(Redacted.value(kept.text)).toBe(Redacted.value(first.text));
  });

  test("is not the development key a local stack uses", async () => {
    const made = await reconcile(undefined);
    expect(Redacted.value(made.text)).not.toBe(SecretsKeyValue.developmentKey);
  });
});
