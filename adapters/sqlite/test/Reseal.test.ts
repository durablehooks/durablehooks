/**
 * Re-encrypting an environment's secrets under the key the cipher seals
 * with now (`Secrets.reseal`), for rotating the secrets key, run for real
 * against SQLite in memory and the real cipher, on test keys per version:
 *
 * - a whole rotation on one database: secrets of both kinds under key 1,
 *   a previous version kept by a roll among them; the cipher given 1 and 2
 *   and sealing with 2; resealed; everything verified, signed and revealed
 *   as before; then key 2 alone reads everything and key 1 alone nothing;
 * - a row replaced, or deleted, while it was being resealed is left to
 *   what replaced it, and is no error, and two runs at once seal each row
 *   again once;
 * - a row that does not decrypt is counted and left as it is;
 * - a second run has nothing to do, and a key that cannot be read fails
 *   the call and writes nothing. Nothing reaches the change log.
 */
import { describe, expect } from "bun:test";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import { Cipher } from "@durablehooks/signatures/application/Cipher";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { asc, eq } from "drizzle-orm";
import { Effect, Layer, Redacted, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { changeLog, secrets as secretsTable } from "../src/schema.ts";
import {
  cipherOn,
  environmentId,
  SecretsTestLayer,
  TestSecretsKey,
} from "./support.ts";

const start = Date.UTC(2026, 11, 1, 12, 0, 0);
const hour = 60 * 60;

const stripe = "whsec_stripe_first_secret_1111";
const stripeNext = "whsec_stripe_second_secret_2222";
const github = "github_secret_3333";

/** Runs `effect` with `Secrets` on a cipher of these versions. */
const withKeys =
  (versions: ReadonlyArray<number>, sealing: number) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provide(
      effect,
      Layer.fresh(Secrets.layer).pipe(
        Layer.provide(cipherOn({ versions, sealing })),
      ),
    );

const setSource = (name: string, secret: string, keepPreviousSeconds = 0) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    return yield* secrets.setSource({
      environmentId,
      name,
      secret: SigningSecret.make(secret),
      keepPreviousSeconds,
      setBy: "usr_owner",
    });
  });

/**
 * What every name verifies, signs and reveals with now, as text: the
 * sources' secrets in force, the destination's signing secrets, and its
 * current one revealed.
 */
const everything = Effect.gen(function* () {
  const secrets = yield* Secrets;
  const texts = (
    found: ReadonlyArray<{
      readonly secret: SigningSecret.SigningSecret;
      readonly label: { readonly standing: string };
    }>,
  ) =>
    found.map((entry) => [Redacted.value(entry.secret), entry.label.standing]);
  return {
    stripe: texts(
      yield* secrets.inForce({ environmentId, kind: "source", name: "stripe" }),
    ),
    github: texts(
      yield* secrets.inForce({ environmentId, kind: "source", name: "github" }),
    ),
    app: texts(yield* secrets.signingSecrets({ environmentId, name: "app" })),
    revealed: Redacted.value(
      (yield* secrets.revealDestination({
        environmentId,
        name: "app",
        setBy: "usr_owner",
      })).secret,
    ),
  };
});

/** Every stored row's place, key version and sealed bytes, in order. */
const rows = Effect.gen(function* () {
  const db = yield* Database;
  return yield* db
    .select({
      kind: secretsTable.kind,
      name: secretsTable.name,
      version: secretsTable.version,
      keyVersion: secretsTable.keyVersion,
      nonce: secretsTable.nonce,
      ciphertext: secretsTable.ciphertext,
    })
    .from(secretsTable)
    .orderBy(
      asc(secretsTable.kind),
      asc(secretsTable.name),
      asc(secretsTable.version),
    );
});

const logged = Effect.gen(function* () {
  const db = yield* Database;
  return (yield* db.select({ seq: changeLog.seq }).from(changeLog)).length;
});

/**
 * Secrets of both kinds under key 1: Stripe rolled, its first kept beside
 * the second; GitHub set; the app's destination secret made and rolled,
 * the first kept.
 */
const setUnderKeyOne = Effect.gen(function* () {
  yield* TestClock.setTime(start);
  yield* setSource("stripe", stripe);
  yield* setSource("stripe", stripeNext, 24 * hour);
  yield* setSource("github", github);
  const secrets = yield* Secrets;
  yield* secrets.revealDestination({
    environmentId,
    name: "app",
    setBy: "usr_owner",
  });
  yield* secrets.rollDestination({
    environmentId,
    name: "app",
    keepPreviousSeconds: hour,
    setBy: "usr_owner",
  });
});

describe("Secrets.reseal", () => {
  it.effect(
    "a whole rotation: resealed under key 2, everything reads as before, then key 2 alone reads all of it",
    () =>
      Effect.gen(function* () {
        yield* setUnderKeyOne;
        const before = yield* everything;
        const logBefore = yield* logged;
        expect((yield* rows).map((row) => row.keyVersion)).toEqual([
          1, 1, 1, 1, 1,
        ]);
        expect(before.stripe).toEqual([
          [stripeNext, "current"],
          [stripe, "previous"],
        ]);
        expect(before.app.length).toBe(2);

        const resealed = yield* withKeys(
          [1, 2],
          2,
        )(
          Effect.gen(function* () {
            const secrets = yield* Secrets;
            const done = yield* secrets.reseal(environmentId);
            // Read through the rotated cipher, as a Worker mid-rotation does.
            const during = yield* everything;
            const again = yield* secrets.reseal(environmentId);
            return { done, during, again };
          }),
        );

        expect(resealed.done).toEqual({ resealed: 5, unreadable: 0 });
        expect(resealed.again).toEqual({ resealed: 0, unreadable: 0 });
        expect(resealed.during).toEqual(before);
        expect((yield* rows).map((row) => row.keyVersion)).toEqual([
          2, 2, 2, 2, 2,
        ]);
        // Nothing a customer sees changed, so nothing was logged.
        expect(yield* logged).toBe(logBefore);

        // Key 1 retired: key 2 alone reads everything.
        const after = yield* withKeys([2], 2)(everything);
        expect(after).toEqual(before);

        // And key 1 alone reads nothing of it.
        const unread = yield* withKeys(
          [1],
          1,
        )(
          Effect.gen(function* () {
            const secrets = yield* Secrets;
            return yield* Effect.forEach(
              [
                secrets.inForce({
                  environmentId,
                  kind: "source",
                  name: "stripe",
                }),
                secrets.inForce({
                  environmentId,
                  kind: "source",
                  name: "github",
                }),
                secrets.signingSecrets({ environmentId, name: "app" }),
              ],
              (read) => Effect.flip(read),
            );
          }),
        );
        expect(unread.map((error) => error._tag)).toEqual([
          "SecretUnreadable",
          "SecretUnreadable",
          "SecretUnreadable",
        ]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a row replaced or deleted while it was being resealed is left to what happened, and is no error",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setSource("stripe", stripe);
        yield* setSource("github", github);
        const db = yield* Database;
        const replacement = "whsec_set_while_resealing_9999";

        // A cipher that, the first time it seals a row again, lets other
        // calls in first, as the object does while WebCrypto is waited on:
        // one sets Stripe's secret anew (sealed under key 2, as anything
        // new is), and GitHub's is removed. Both rows were read before.
        const meanwhile = yield* Ref.make(true);
        const rotated = yield* Cipher.pipe(
          Effect.provide(cipherOn({ versions: [1, 2], sealing: 2 })),
        );
        const interference = Effect.gen(function* () {
          yield* withKeys([1, 2], 2)(setSource("stripe", replacement));
          yield* db.delete(secretsTable).where(eq(secretsTable.name, "github"));
        });
        const services =
          yield* Effect.context<Effect.Services<typeof interference>>();
        const interrupting = Cipher.of({
          ...rotated,
          encrypt: (address, secret) =>
            Effect.gen(function* () {
              if (yield* Ref.get(meanwhile)) {
                yield* Ref.set(meanwhile, false);
                yield* interference.pipe(
                  Effect.provideContext(services),
                  Effect.orDie,
                );
              }
              return yield* rotated.encrypt(address, secret);
            }),
        });

        const done = yield* Effect.gen(function* () {
          const secrets = yield* Secrets;
          return yield* secrets.reseal(environmentId);
        }).pipe(
          Effect.provide(
            Layer.fresh(Secrets.layer).pipe(
              Layer.provide(Layer.succeed(Cipher, interrupting)),
            ),
          ),
        );

        // Neither Stripe's old row nor GitHub's was written over: one was
        // replaced, the other is gone.
        expect(done.unreadable).toBe(0);
        expect(done.resealed).toBe(0);
        const left = yield* rows;
        expect(
          left.map((row) => [row.name, row.version, row.keyVersion]),
        ).toEqual([["stripe", 2, 2]]);
        const read = yield* withKeys(
          [2],
          2,
        )(
          Effect.gen(function* () {
            const secrets = yield* Secrets;
            return yield* secrets.inForce({
              environmentId,
              kind: "source",
              name: "stripe",
            });
          }),
        );
        expect(read.map((entry) => Redacted.value(entry.secret))).toEqual([
          replacement,
        ]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "two runs at once seal each row again once: a row the other run wrote first is not written over",
    () =>
      Effect.gen(function* () {
        yield* setUnderKeyOne;
        const before = yield* everything;

        const [one, two] = yield* withKeys(
          [1, 2],
          2,
        )(
          Effect.gen(function* () {
            const secrets = yield* Secrets;
            return yield* Effect.all(
              [secrets.reseal(environmentId), secrets.reseal(environmentId)],
              { concurrency: "unbounded" },
            );
          }),
        );

        // Both read all five before either wrote; each row went to one.
        expect((one?.resealed ?? 0) + (two?.resealed ?? 0)).toBe(5);
        expect((yield* rows).map((row) => row.keyVersion)).toEqual([
          2, 2, 2, 2, 2,
        ]);
        expect(yield* withKeys([2], 2)(everything)).toEqual(before);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a row that does not decrypt is counted and left as it is; the others are resealed",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setSource("stripe", stripe);
        yield* setSource("github", github);
        yield* setSource("shopify", "shpss_third_secret_4444");
        const db = yield* Database;
        // GitHub's row damaged, Shopify's under a version nobody binds.
        const [githubRow] = (yield* rows).filter(
          (row) => row.name === "github",
        );
        const damaged = new Uint8Array(githubRow?.ciphertext ?? []);
        damaged[0] = (damaged[0] ?? 0) ^ 1;
        yield* db
          .update(secretsTable)
          .set({ ciphertext: damaged })
          .where(eq(secretsTable.name, "github"));
        yield* db
          .update(secretsTable)
          .set({ keyVersion: 7 })
          .where(eq(secretsTable.name, "shopify"));
        const untouched = (yield* rows).filter((row) => row.name !== "stripe");

        const [first, second] = yield* withKeys(
          [1, 2],
          2,
        )(
          Effect.gen(function* () {
            const secrets = yield* Secrets;
            return [
              yield* secrets.reseal(environmentId),
              yield* secrets.reseal(environmentId),
            ];
          }),
        );

        expect(first).toEqual({ resealed: 1, unreadable: 2 });
        // Still there, still counted, still not an error.
        expect(second).toEqual({ resealed: 0, unreadable: 2 });
        expect((yield* rows).filter((row) => row.name !== "stripe")).toEqual(
          untouched,
        );
        expect(
          (yield* rows)
            .filter((row) => row.name === "stripe")
            .map((row) => row.keyVersion),
        ).toEqual([2]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a key that cannot be read fails the call and writes nothing; run again, it finishes",
    () =>
      Effect.gen(function* () {
        yield* setUnderKeyOne;
        const before = yield* rows;
        const key = yield* TestSecretsKey;
        yield* Ref.set(key.readable, false);

        const reseal = withKeys(
          [1, 2],
          2,
        )(
          Effect.gen(function* () {
            const secrets = yield* Secrets;
            return yield* secrets.reseal(environmentId);
          }),
        );
        const failed = yield* reseal.pipe(Effect.flip);

        expect(failed._tag).toBe("SecretsKeyUnavailable");
        expect(yield* rows).toEqual(before);

        yield* Ref.set(key.readable, true);
        expect(yield* reseal).toEqual({ resealed: 5, unreadable: 0 });
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect("an environment with nothing to reseal answers nothing", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      expect(yield* secrets.reseal(environmentId)).toEqual({
        resealed: 0,
        unreadable: 0,
      });
    }).pipe(Effect.provide(SecretsTestLayer)),
  );
});
