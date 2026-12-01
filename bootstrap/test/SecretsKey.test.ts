/**
 * The secrets keys the bootstrap keeps (`KeptKey`, `SecretsKey.ts`):
 *
 * - the provider's reconcile in each case: a key in state kept, one
 *   generated when there is none, one seeded from a restore, and a
 *   different key given for one in state refused, as it is planned and as
 *   it is applied; never the development key;
 * - the engine's own treatment, applied for real on Alchemy's engine with
 *   state in memory and only the kept keys declared (nothing of an
 *   account): kept across runs, not replaced when the restore input comes
 *   or goes, seeded after a lost state, a different key refused with state
 *   unchanged; a `sealing` or `reading` line protected, so deleting it
 *   stops the run, and a `retiring` one deleted by the run after its line
 *   goes.
 *
 * The Secrets Store secrets beside them need an account, so what applying
 * those does is read from Alchemy's source, not run (docs/signatures.md).
 */
import { describe, expect, test } from "bun:test";
import * as Core from "@alchemy.run/test/Core";
import * as SecretsKeyValue from "@durablehooks/secrets-store/SecretsKeyValue";
import type { Keyring } from "@durablehooks/secrets-store/SecretsKeyring";
import { findProvider } from "alchemy/Provider";
import { Cause, Effect, Exit, Option, Redacted } from "effect";
import { KeptKey, KeptKeyProvider } from "../src/KeptKey.ts";
import { keptKeys, policyOf, type Restores } from "../src/SecretsKey.ts";

type Output = { readonly key: Redacted.Redacted<string> } | undefined;

const provider = findProvider(KeptKey).pipe(Effect.provide(KeptKeyProvider()));

/** Runs the provider's reconcile as the engine would, given what state holds. */
const reconcile = (output: Output, restore?: string) =>
  Effect.runPromiseExit(
    Effect.flatMap(provider, (kept) =>
      kept.reconcile({
        id: "SecretsKeyValue1",
        news: {
          restore: restore === undefined ? undefined : Redacted.make(restore),
        },
        output,
      } as unknown as Parameters<typeof kept.reconcile>[0]),
    ),
  );

/** Runs the provider's diff as the plan would. */
const diff = (output: Output, restore?: string) =>
  Effect.runPromiseExit(
    Effect.flatMap(provider, (kept) =>
      (kept.diff ?? (() => Effect.void))({
        id: "SecretsKeyValue1",
        news: {
          restore: restore === undefined ? undefined : Redacted.make(restore),
        },
        output,
      } as unknown as Parameters<NonNullable<typeof kept.diff>>[0]),
    ),
  );

/** What an exit succeeded with, or a failed test saying why it did not. */
const valueOf = <A>(exit: Exit.Exit<A, unknown>): A => {
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  throw new Error(Cause.pretty(exit.cause));
};

const keyOf = (exit: Exit.Exit<{ key: Redacted.Redacted<string> }, unknown>) =>
  Redacted.value(valueOf(exit).key);

const failureTag = (exit: Exit.Exit<unknown, unknown>) =>
  Option.match(Exit.findErrorOption(exit), {
    onNone: () => undefined,
    onSome: (error) => (error as { readonly _tag?: string })._tag,
  });

const copy = "ab".repeat(32);
const other = "cd".repeat(32);

describe("a kept key's reconcile", () => {
  test("generates a key the environment Worker reads when state holds none", async () => {
    const made = keyOf(await reconcile(undefined));
    expect(Option.getOrThrow(SecretsKeyValue.decode(made)).length).toBe(32);
    expect(made).toMatch(/^[0-9a-f]{64}$/);
    expect(made).not.toBe(SecretsKeyValue.developmentKey(1));
    expect(keyOf(await reconcile(undefined))).not.toBe(made);
  });

  test("keeps the key state holds, whatever else is said", async () => {
    const first = await reconcile(undefined);
    const kept = valueOf(first);
    expect(keyOf(await reconcile(kept))).toBe(keyOf(first));
    // Given back as it is, in either case, nothing changes.
    expect(keyOf(await reconcile(kept, keyOf(first)))).toBe(keyOf(first));
    expect(keyOf(await reconcile(kept, keyOf(first).toUpperCase()))).toBe(
      keyOf(first),
    );
  });

  test("is seeded with the key given to restore when state holds none", async () => {
    expect(keyOf(await reconcile(undefined, copy))).toBe(copy);
    expect(keyOf(await reconcile(undefined, copy.toUpperCase()))).toBe(copy);
  });

  test("refuses a different key for one in state, as it is planned and as it is applied", async () => {
    const kept = { key: Redacted.make(copy) };
    const planned = await diff(kept, other);
    const applied = await reconcile(kept, other);

    expect(failureTag(planned)).toBe("KeyMismatch");
    expect(failureTag(applied)).toBe("KeyMismatch");
    // Its message names the resource, never a key.
    const message = Cause.pretty(
      Exit.isFailure(planned) ? planned.cause : Cause.empty,
    );
    expect(message).toContain("SecretsKeyValue1");
    expect(message).not.toContain(copy);
    expect(message).not.toContain(other);
    expect(Exit.isSuccess(await diff(kept, copy))).toBe(true);
    expect(Exit.isSuccess(await diff(undefined, other))).toBe(true);
  });
});

/** Options for the engine: the kept key's provider alone, state in memory. */
const engine = { providers: KeptKeyProvider() } satisfies Core.MakeOptions;

/** A stack of its own, with state of its own in memory, for one test. */
const scratch = (name: string) => Core.scratchStack(engine, name);

/** Declares the kept keys of `keyring`, and answers them by version. */
const declare = (keyring: Keyring, restores: Restores = new Map()) =>
  Effect.map(keptKeys(keyring, restores), (keys) =>
    keys.map((kept) => kept.key),
  );

/** Applies the declaration to a scratch stack, as `alchemy deploy` would. */
const apply = (
  stack: Core.ScratchStack,
  keyring: Keyring,
  restores?: Restores,
) =>
  Core.run(
    Effect.exit(stack.deploy(declare(keyring, restores))),
    engine,
  ) as Promise<Exit.Exit<ReadonlyArray<Redacted.Redacted<string>>, unknown>>;

const texts = (
  exit: Exit.Exit<ReadonlyArray<Redacted.Redacted<string>>, unknown>,
) => valueOf(exit).map(Redacted.value);

const one: Keyring = [{ version: 1, state: "sealing" }];

describe("the kept keys, applied on Alchemy's engine", () => {
  test("a key is kept across runs, and not replaced when a restore comes or goes", async () => {
    const stack = scratch("kept-across-runs");
    const [first] = texts(await apply(stack, one));
    const [second] = texts(await apply(stack, one));
    // Given back as it is: the props change, the key does not.
    const [restored] = texts(
      await apply(stack, one, new Map([[1, Redacted.make(first ?? "")]])),
    );
    // And the restore input gone again.
    const [after] = texts(await apply(stack, one));

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect([second, restored, after]).toEqual([first, first, first]);
  });

  test("a different key given to restore one in state stops the run, and the key stays", async () => {
    const stack = scratch("different-refused");
    const [first] = texts(await apply(stack, one));
    const refused = await apply(
      stack,
      one,
      new Map([[1, Redacted.make(other)]]),
    );
    const [after] = texts(await apply(stack, one));

    expect(Exit.isFailure(refused)).toBe(true);
    expect(after).toBe(first);
  });

  test("after a lost state, the key given back is kept, and stays once it is no longer given", async () => {
    const stack = scratch("seeded-after-loss");
    const [seeded] = texts(
      await apply(stack, one, new Map([[1, Redacted.make(copy)]])),
    );
    const [after] = texts(await apply(stack, one));

    expect([seeded, after]).toEqual([copy, copy]);
  });

  test("each version has a key of its own", async () => {
    const stack = scratch("a-key-each");
    const [first, second] = texts(
      await apply(stack, [
        { version: 1, state: "reading" },
        { version: 2, state: "sealing" },
      ]),
    );
    expect(first).not.toBe(second);
  });

  test("a protected line's deletion stops the run; a retiring one's is applied by the run after", async () => {
    const stack = scratch("retiring");
    const [, second] = texts(
      await apply(stack, [
        { version: 1, state: "sealing" },
        { version: 2, state: "reading" },
      ]),
    );

    // Deleting a reading line straight away is refused.
    const refused = await apply(stack, one);
    expect(Exit.isFailure(refused)).toBe(true);
    expect(failureTag(refused)).toBe("ProtectedResource");

    // Retiring it first, and then deleting it, is applied.
    const retiring = texts(
      await apply(stack, [
        { version: 1, state: "sealing" },
        { version: 2, state: "retiring" },
      ]),
    );
    expect(retiring[1]).toBe(second);
    expect(Exit.isSuccess(await apply(stack, one))).toBe(true);

    // Gone: declared again, version 2 is a new key.
    const [, again] = texts(
      await apply(stack, [
        { version: 1, state: "sealing" },
        { version: 2, state: "reading" },
      ]),
    );
    expect(again).not.toBe(second);
  });

  test("the policy of each state", () => {
    expect(policyOf("sealing")).toBe("protect");
    expect(policyOf("reading")).toBe("protect");
    expect(policyOf("retiring")).toBe("destroy");
  });
});
