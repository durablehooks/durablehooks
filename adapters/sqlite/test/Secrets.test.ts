/**
 * An environment's secrets, run for real against SQLite in memory and the
 * real cipher: a source's set, replaced, rolled with an overlap that ends
 * exactly when it says, set again without being kept beside itself, and
 * removed; a destination's made once however
 * often and however fast it is asked for, and rolled. What is listed and
 * logged never holds a secret, what is stored is not the secret, and a key
 * that cannot be read stores nothing.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  Cipher,
  SecretsKeyUnavailable,
} from "@durablehooks/signatures/application/Cipher";
import { SecretRepository } from "@durablehooks/signatures/application/SecretRepository";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import { SecretRecord } from "@durablehooks/signatures/domain/SecretRecord";
import { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { asc, eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Redacted, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { changeLog, routing, secrets as secretsTable } from "../src/schema.ts";
import {
  cipherOn,
  environmentId,
  SecretsTestLayer,
  TestSecretsKey,
} from "./support.ts";

const start = Date.UTC(2026, 10, 30, 12, 0, 0);
const hour = 60 * 60;

const stripe = "whsec_stripe_first_secret_1111";
const stripeNext = "whsec_stripe_second_secret_2222";
const stripeThird = "whsec_stripe_third_secret_3333";
const stripeFourth = "whsec_stripe_fourth_secret_4444";

const setStripe = (secret: string, keepPreviousSeconds = 0) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    return yield* secrets.setSource({
      environmentId,
      name: "stripe",
      secret: SigningSecret.make(secret),
      keepPreviousSeconds,
      setBy: "usr_owner",
    });
  });

/** The source's secrets in force now, as their text and standing. */
const stripeInForce = Effect.gen(function* () {
  const secrets = yield* Secrets;
  const found = yield* secrets.inForce({
    environmentId,
    kind: "source",
    name: "stripe",
  });
  return found.map((entry) => [
    Redacted.value(entry.secret),
    entry.label.standing,
  ]);
});

/** Every row of the change log, oldest first. */
const logged = Effect.gen(function* () {
  const db = yield* Database;
  return yield* db
    .select({ kind: changeLog.kind, payload: changeLog.payload })
    .from(changeLog)
    .orderBy(asc(changeLog.seq));
});

const rowsOf = (name: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    return yield* db
      .select()
      .from(secretsTable)
      .where(eq(secretsTable.name, name))
      .orderBy(asc(secretsTable.version));
  });

const encodeSummaries = Schema.encodeEffect(
  Schema.toCodecJson(Schema.Array(SecretSummary)),
);

const bytes = (text: string) => new TextEncoder().encode(text);

/** Whether `needle` appears anywhere in `haystack`. */
const contains = (haystack: Uint8Array, needle: Uint8Array) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

describe("Secrets", () => {
  it.effect(
    "replacing routing during encryption cannot install the retired reservation's secret",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        yield* db.insert(routing).values({
          id: 1,
          version: 1,
          appliedAt: start,
          definition: { destinations: {}, connections: [] },
        });
        const replacing = Layer.effect(
          Cipher,
          Effect.map(Cipher, (cipher) =>
            Cipher.of({
              ...cipher,
              encrypt: (address, secret) =>
                cipher
                  .encrypt(address, secret)
                  .pipe(
                    Effect.tap(() =>
                      db
                        .update(routing)
                        .set({ version: 2 })
                        .where(eq(routing.id, 1))
                        .pipe(Effect.orDie),
                    ),
                  ),
            }),
          ),
        ).pipe(Layer.provide(cipherOn({ versions: [1], sealing: 1 })));
        const install = Effect.flatMap(Secrets, (secrets) =>
          secrets.setSource({
            environmentId,
            name: "stripe",
            secret: SigningSecret.make(stripe),
            keepPreviousSeconds: 0,
            setBy: "test",
            initial: true,
            reservationVersion: 1,
          }),
        );
        const failure = yield* install.pipe(
          Effect.provide(
            Layer.fresh(Secrets.layer).pipe(Layer.provide(replacing)),
          ),
          Effect.flip,
        );
        expect(failure._tag).toBe("InvalidSecret");
        expect(yield* stripeInForce).toEqual([]);
        expect(yield* logged).toEqual([]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect("a source's secret is set, and shown only by its last four", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const set = yield* setStripe(stripe);
      const secrets = yield* Secrets;

      expect(set.kind).toBe("source");
      expect(set.name).toBe("stripe");
      expect(set.lastFour).toBe("1111");
      expect(set.setBy).toBe("usr_owner");
      expect(DateTime.toEpochMillis(set.setAt)).toBe(start);
      expect(set.previous).toEqual([]);
      expect(yield* secrets.list).toEqual([set]);
      expect(yield* stripeInForce).toEqual([[stripe, "current"]]);
      expect(yield* logged).toEqual([
        {
          kind: "SecretSet",
          payload: {
            _tag: "SecretSet",
            kind: "source",
            name: "stripe",
            lastFour: "1111",
            occurredAt: new Date(start).toISOString(),
          },
        },
      ]);
    }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "setting it again replaces it, and the old one is no longer accepted",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(stripe);
        const replaced = yield* setStripe(stripeNext);

        expect(replaced.lastFour).toBe("2222");
        expect(replaced.previous).toEqual([]);
        expect(yield* stripeInForce).toEqual([[stripeNext, "current"]]);
        expect((yield* rowsOf("stripe")).map((row) => row.version)).toEqual([
          2,
        ]);
        expect((yield* logged).map((row) => row.kind)).toEqual([
          "SecretSet",
          "SecretSet",
        ]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "rolled with a time to keep it, the old one is accepted until then and not at that moment",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(stripe);
        const rolled = yield* setStripe(stripeNext, 24 * hour);
        const secrets = yield* Secrets;
        const until = start + 24 * hour * 1000;

        expect(rolled.lastFour).toBe("2222");
        expect(
          rolled.previous.map((previous) => ({
            lastFour: previous.lastFour,
            until: DateTime.toEpochMillis(previous.acceptedUntil),
          })),
        ).toEqual([{ lastFour: "1111", until }]);
        expect(yield* stripeInForce).toEqual([
          [stripeNext, "current"],
          [stripe, "previous"],
        ]);
        expect((yield* logged).at(-1)).toEqual({
          kind: "SecretRolled",
          payload: {
            _tag: "SecretRolled",
            kind: "source",
            name: "stripe",
            lastFour: "2222",
            previousLastFour: "1111",
            previousUntil: new Date(until).toISOString(),
            occurredAt: new Date(start).toISOString(),
          },
        });

        // A millisecond before its end it is still accepted.
        yield* TestClock.setTime(until - 1);
        expect((yield* stripeInForce).length).toBe(2);
        // At its end, it is not.
        yield* TestClock.setTime(until);
        expect(yield* stripeInForce).toEqual([[stripeNext, "current"]]);
        const [listed] = yield* secrets.list;
        expect(listed?.previous).toEqual([]);

        // Kept until a change is next made, which deletes it.
        expect((yield* rowsOf("stripe")).length).toBe(2);
        yield* setStripe(stripeThird);
        expect((yield* rowsOf("stripe")).map((row) => row.version)).toEqual([
          3,
        ]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "at most three are accepted at once: a roll that would make a fourth is refused, a replace is not, and leaves only itself",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, 1 * hour);
        yield* TestClock.adjust("10 minutes");
        yield* setStripe(stripeThird, 2 * hour);

        const refused = yield* setStripe(stripeFourth, hour).pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "TooManySecrets",
          kind: "source",
          name: "stripe",
          max: 3,
          freeAt: new Date(start + hour * 1000).toISOString(),
        });
        expect((yield* stripeInForce).map(([text]) => text)).toEqual([
          stripeThird,
          stripeNext,
          stripe,
        ]);

        // Without keeping the current one, it is the only one: the
        // previous ones go with the current.
        const replaced = yield* setStripe(stripeFourth);
        expect(replaced.lastFour).toBe("4444");
        expect(replaced.previous).toEqual([]);
        expect(yield* stripeInForce).toEqual([[stripeFourth, "current"]]);
        expect((yield* rowsOf("stripe")).map((row) => row.version)).toEqual([
          4,
        ]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a leaked secret kept by an earlier roll stops being accepted when a new one is set without a keep",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        // A is rolled to B, A kept for seven days; then A is found leaked.
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, 7 * 24 * hour);
        yield* TestClock.adjust("1 hour");
        const set = yield* setStripe(stripeThird);

        expect(set.previous).toEqual([]);
        expect(yield* stripeInForce).toEqual([[stripeThird, "current"]]);
        expect((yield* rowsOf("stripe")).map((row) => row.version)).toEqual([
          3,
        ]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "the secret in force set again with a keep is set, not rolled, and is not kept beside itself",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, 2 * hour);
        yield* TestClock.adjust("10 minutes");
        const again = yield* setStripe(stripeNext, 24 * hour);

        // One current, and the earlier previous one with its own end.
        expect(again.lastFour).toBe("2222");
        expect(
          again.previous.map((previous) => ({
            lastFour: previous.lastFour,
            until: DateTime.toEpochMillis(previous.acceptedUntil),
          })),
        ).toEqual([{ lastFour: "1111", until: start + 2 * hour * 1000 }]);
        expect(yield* stripeInForce).toEqual([
          [stripeNext, "current"],
          [stripe, "previous"],
        ]);
        expect((yield* rowsOf("stripe")).map((row) => row.version)).toEqual([
          1, 3,
        ]);
        expect((yield* logged).at(-1)).toEqual({
          kind: "SecretSet",
          payload: {
            _tag: "SecretSet",
            kind: "source",
            name: "stripe",
            lastFour: "2222",
            occurredAt: new Date(start + 10 * 60 * 1000).toISOString(),
          },
        });

        // And with nothing else kept, it is the one secret.
        yield* setStripe(stripeThird);
        const alone = yield* setStripe(stripeThird, 24 * hour);
        expect(alone.previous).toEqual([]);
        expect(yield* stripeInForce).toEqual([[stripeThird, "current"]]);
        expect((yield* logged).at(-1)?.kind).toBe("SecretSet");
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a secret an earlier roll kept, set again, is current and not also previous, and the others are kept",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        // A, rolled to B keeping A for an hour, rolled to C keeping B for two.
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, hour);
        yield* setStripe(stripeThird, 2 * hour);

        // B again, keeping C for a day: three in force, not four, so it is
        // not refused; A keeps its hour.
        const back = yield* setStripe(stripeNext, 24 * hour);

        expect(back.lastFour).toBe("2222");
        expect(
          back.previous.map((previous) => ({
            lastFour: previous.lastFour,
            until: DateTime.toEpochMillis(previous.acceptedUntil),
          })),
        ).toEqual([
          { lastFour: "3333", until: start + 24 * hour * 1000 },
          { lastFour: "1111", until: start + hour * 1000 },
        ]);
        expect(yield* stripeInForce).toEqual([
          [stripeNext, "current"],
          [stripeThird, "previous"],
          [stripe, "previous"],
        ]);
        expect((yield* rowsOf("stripe")).map((row) => row.version)).toEqual([
          1, 3, 4,
        ]);
        expect((yield* logged).at(-1)?.payload).toMatchObject({
          _tag: "SecretRolled",
          lastFour: "2222",
          previousLastFour: "3333",
          previousUntil: new Date(start + 24 * hour * 1000).toISOString(),
        });
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a different secret with a keep is still a roll: the one in force is kept beside it",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, hour);
        const rolled = yield* setStripe(stripeThird, hour);

        expect(rolled.previous.map((previous) => previous.lastFour)).toEqual([
          "2222",
          "1111",
        ]);
        expect((yield* stripeInForce).map(([text]) => text)).toEqual([
          stripeThird,
          stripeNext,
          stripe,
        ]);
        expect((yield* logged).map((row) => row.kind)).toEqual([
          "SecretSet",
          "SecretRolled",
          "SecretRolled",
        ]);
        // A fourth is refused as ever.
        const refused = yield* setStripe(stripeFourth, hour).pipe(Effect.flip);
        expect(refused._tag).toBe("TooManySecrets");
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "removing a source's secret removes the previous ones too, and removing nothing is refused",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const secrets = yield* Secrets;
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, hour);

        yield* secrets.removeSource("stripe");
        const again = yield* secrets.removeSource("stripe").pipe(Effect.flip);

        expect(yield* secrets.list).toEqual([]);
        expect(yield* stripeInForce).toEqual([]);
        expect(yield* rowsOf("stripe")).toEqual([]);
        expect(again).toMatchObject({
          _tag: "SecretNotFound",
          kind: "source",
          name: "stripe",
        });
        expect((yield* logged).at(-1)).toEqual({
          kind: "SecretRemoved",
          payload: {
            _tag: "SecretRemoved",
            kind: "source",
            name: "stripe",
            lastFour: "2222",
            occurredAt: new Date(start).toISOString(),
          },
        });
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a destination's secret is made the first time, once, however often and however fast it is asked for",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const secrets = yield* Secrets;
        const reveal = secrets.revealDestination({
          environmentId,
          name: "app",
          setBy: "usr_owner",
        });

        const together = yield* Effect.all([reveal, reveal, reveal], {
          concurrency: "unbounded",
        });
        const later = yield* reveal;
        const texts = [...together, later].map((revealed) =>
          Redacted.value(revealed.secret),
        );

        const made = Redacted.value(later.secret);
        expect(new Set(texts)).toEqual(new Set([made]));
        expect(made).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
        expect(later.record.lastFour).toBe(made.slice(-4));
        expect((yield* rowsOf("app")).length).toBe(1);
        expect((yield* logged).map((row) => row.kind)).toEqual(["SecretSet"]);

        const signing = yield* secrets.signingSecrets({
          environmentId,
          name: "app",
        });
        expect(
          signing.map((entry) => [
            Redacted.value(entry.secret),
            entry.label.standing,
          ]),
        ).toEqual([[made, "current"]]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a destination's secret is rolled: the new one is answered, and the old one signs beside it while it is kept",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const secrets = yield* Secrets;
        const first = yield* secrets.revealDestination({
          environmentId,
          name: "app",
          setBy: "usr_owner",
        });

        const rolled = yield* secrets.rollDestination({
          environmentId,
          name: "app",
          keepPreviousSeconds: hour,
          setBy: "key_ci",
        });
        const revealed = yield* secrets.revealDestination({
          environmentId,
          name: "app",
          setBy: "usr_owner",
        });
        const signing = yield* secrets.signingSecrets({
          environmentId,
          name: "app",
        });

        expect(Redacted.value(rolled.secret)).not.toBe(
          Redacted.value(first.secret),
        );
        expect(Redacted.value(revealed.secret)).toBe(
          Redacted.value(rolled.secret),
        );
        expect(rolled.record.setBy).toBe("key_ci");
        expect(
          signing.map((entry) => [
            Redacted.value(entry.secret),
            entry.label.standing,
          ]),
        ).toEqual([
          [Redacted.value(rolled.secret), "current"],
          [Redacted.value(first.secret), "previous"],
        ]);
        expect((yield* logged).map((row) => row.kind)).toEqual([
          "SecretSet",
          "SecretRolled",
        ]);

        // Rolled again, keeping nothing: only the newest signs.
        const again = yield* secrets.rollDestination({
          environmentId,
          name: "app",
          keepPreviousSeconds: 0,
          setBy: "usr_owner",
        });
        const now = yield* secrets.signingSecrets({
          environmentId,
          name: "app",
        });
        expect(now.map((entry) => Redacted.value(entry.secret))).toEqual([
          Redacted.value(again.secret),
        ]);
        expect((yield* rowsOf("app")).length).toBe(1);
        expect((yield* logged).at(-1)?.payload).toMatchObject({
          _tag: "SecretRolled",
          previousUntil: null,
        });
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "an older key that cannot be read now does not stop a roll: what it sealed is kept, as before there was a comparison",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(stripe);
        // The key that sealed what is stored cannot be read, while the one
        // the new secret is sealed with can.
        const sealingOnly = Layer.effect(
          Cipher,
          Effect.map(Cipher, (cipher) =>
            Cipher.of({
              ...cipher,
              decrypt: () =>
                Effect.fail(
                  new SecretsKeyUnavailable({
                    message: "The key is unreadable.",
                  }),
                ),
            }),
          ),
        ).pipe(Layer.provide(cipherOn({ versions: [1], sealing: 1 })));
        const rolled = yield* setStripe(stripeNext, hour).pipe(
          Effect.provide(
            Layer.fresh(Secrets.layer).pipe(Layer.provide(sealingOnly)),
          ),
        );

        expect(rolled.lastFour).toBe("2222");
        expect(yield* stripeInForce).toEqual([
          [stripeNext, "current"],
          [stripe, "previous"],
        ]);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a change drops only the rows it compared: one stored again under a reused version refuses it, and nothing is written",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const repository = yield* SecretRepository;
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, hour);
        const at = DateTime.makeUnsafe(start);
        const read = yield* repository.read("source", "stripe", at);
        const [current, previous] = read.inForce;

        // Meanwhile every secret of the name is removed and set again, so
        // the versions read are used again, by rows sealed anew.
        yield* repository.remove("source", "stripe", []);
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, hour);
        const before = yield* rowsOf("stripe");
        const logBefore = (yield* logged).length;

        // A change made over the first read, dropping its version 1: the
        // newest version is 2 again, but version 1 is another row now.
        const written = yield* repository.write({
          kind: "source",
          name: "stripe",
          at,
          expectedVersion: read.latestVersion,
          add: {
            record: new SecretRecord({
              ...current!.record,
              version: read.latestVersion + 1,
            }),
            sealed: current!.sealed,
          },
          currentUntil: Option.some(DateTime.addDuration(at, "1 hour")),
          drop: [previous!],
          events: [],
        });

        expect(written).toBe(false);
        expect(yield* rowsOf("stripe")).toEqual(before);
        expect((yield* logged).length).toBe(logBefore);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "neither what is listed nor what is logged holds a secret, and what is stored is not one",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const secrets = yield* Secrets;
        yield* setStripe(stripe);
        yield* setStripe(stripeNext, hour);
        const app = yield* secrets.revealDestination({
          environmentId,
          name: "app",
          setBy: "usr_owner",
        });
        const texts = [stripe, stripeNext, Redacted.value(app.secret)];

        const listed = JSON.stringify(
          yield* encodeSummaries(yield* secrets.list),
        );
        const log = JSON.stringify(yield* logged);
        const rows = [...(yield* rowsOf("stripe")), ...(yield* rowsOf("app"))];

        for (const text of texts) {
          expect(listed).not.toContain(text);
          expect(log).not.toContain(text);
          for (const row of rows) {
            expect(contains(row.ciphertext, bytes(text))).toBe(false);
          }
        }
        expect(listed).toContain("1111");
        expect(rows.map((row) => row.keyVersion)).toEqual([1, 1, 1]);
        expect(
          new Set(rows.map((row) => Buffer.from(row.nonce).toString("hex")))
            .size,
        ).toBe(3);
        expect(rows.every((row) => row.nonce.length === 12)).toBe(true);
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a row moved to another name does not decrypt there, and says which",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const secrets = yield* Secrets;
        const db = yield* Database;
        yield* setStripe(stripe);
        yield* db
          .update(secretsTable)
          .set({ name: "github" })
          .where(eq(secretsTable.name, "stripe"));

        const moved = yield* secrets
          .inForce({ environmentId, kind: "source", name: "github" })
          .pipe(Effect.flip);
        const elsewhere = yield* secrets
          .inForce({
            environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
            kind: "source",
            name: "github",
          })
          .pipe(Effect.flip);

        expect(moved).toMatchObject({
          _tag: "SecretUnreadable",
          kind: "source",
          name: "github",
        });
        expect(elsewhere._tag).toBe("SecretUnreadable");
      }).pipe(Effect.provide(SecretsTestLayer)),
  );

  it.effect(
    "a key that cannot be read fails the call, and nothing is stored",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const secrets = yield* Secrets;
        const key = yield* TestSecretsKey;
        yield* Ref.set(key.readable, false);

        const set = yield* setStripe(stripe).pipe(Effect.flip);
        const revealed = yield* secrets
          .revealDestination({ environmentId, name: "app", setBy: "usr_owner" })
          .pipe(Effect.flip);

        expect(set._tag).toBe("SecretsKeyUnavailable");
        expect(revealed._tag).toBe("SecretsKeyUnavailable");
        expect(yield* secrets.list).toEqual([]);
        expect(yield* logged).toEqual([]);

        // Once it can be read again, it all works.
        yield* Ref.set(key.readable, true);
        expect((yield* setStripe(stripe)).lastFour).toBe("1111");
      }).pipe(Effect.provide(SecretsTestLayer)),
  );
});
