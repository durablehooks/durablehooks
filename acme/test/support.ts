/**
 * What Acme's tests run on: the real ledger (`LedgerD1.ts`) on SQLite in
 * memory with the committed migrations applied, settings of a test's own,
 * and the crypto Workers have, from WebCrypto (or, where a test moves the
 * clock, the same answers computed at once).
 */
import { createHash, createHmac } from "node:crypto";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { EffectLogger } from "drizzle-orm/effect-core";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { DateTime, Effect, Layer, Redacted } from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";
import type { CanaryVerdict } from "@durablehooks/api/Canary";
import * as LedgerD1 from "../src/adapters/LedgerD1.ts";
import { LedgerDatabase } from "../src/adapters/LedgerDatabase.ts";
import { relations } from "../src/adapters/schema.ts";
import {
  type Checked,
  Ledger,
  type NewEvent,
} from "../src/application/Ledger.ts";
import { Settings, type SettingsShape } from "../src/application/Settings.ts";
import * as EventIds from "../src/domain/EventIds.ts";
import { deadlineOf } from "../src/domain/Plan.ts";
import { planOf } from "../src/domain/Scenario.ts";
import * as Schedule from "../src/domain/Schedule.ts";
import { steady } from "../src/scenarios/Steady.ts";

const migrationsFolder = new URL("../migrations", import.meta.url).pathname;

/**
 * A fresh ledger database with the migrations applied, and nothing in it;
 * `onStatement` is told of every statement it executes, as it executes it.
 */
export const testDatabase = (onStatement?: (statement: string) => void) =>
  Layer.effect(
    LedgerDatabase,
    Effect.gen(function* () {
      const db = yield* BunDrizzle.make({ relations }).pipe(
        Effect.provideService(
          EffectLogger,
          EffectLogger.of({
            logQuery: (statement) =>
              Effect.sync(() => onStatement?.(statement)),
          }),
        ),
        Effect.provide(BunDrizzle.DefaultServices),
      );
      yield* migrate(db, { migrationsFolder }).pipe(Effect.orDie);
      return db;
    }),
  ).pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:" })));

export const TestDatabase = testDatabase();

export const TestLedger = LedgerD1.layer.pipe(Layer.provideMerge(TestDatabase));

export const Crypto = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
);

const nodeHash: Record<Digest.Algorithm["name"], string> = {
  MD5: "md5",
  "SHA-1": "sha1",
  "SHA-256": "sha256",
  "SHA-384": "sha384",
  "SHA-512": "sha512",
};

const hashed = (algorithm: Digest.Algorithm, data: Uint8Array): Uint8Array =>
  new Uint8Array(createHash(nodeHash[algorithm.name]).update(data).digest());

/**
 * The same digests and HMACs, computed at once instead of on WebCrypto's
 * own threads. A test that moves a `TestClock` uses this: WebCrypto answers
 * in real time, so with it the clock could step while a hash was still
 * being made, and when an arrival was recorded would depend on the machine.
 * With this nothing in the loop waits on anything but the clock.
 */
export const CryptoAtOnce = Layer.mergeAll(
  Layer.succeed(
    Digest.Digest,
    Digest.Digest.of({
      digest: (algorithm, data) => Effect.sync(() => hashed(algorithm, data)),
      digestHex: (algorithm, data) =>
        Effect.sync(() =>
          createHash(nodeHash[algorithm.name]).update(data).digest("hex"),
        ),
    }),
  ),
  Mac.layerWebCryptoWith({
    hmac: (hash, key, data) =>
      new Uint8Array(createHmac(nodeHash[hash], key).update(data).digest()),
  }).pipe(Layer.provide(SecureRandom.layerWebCrypto)),
);

export const signingSecret = "acme-test-signing-secret";
export const reportToken = "acme-test-report-token";

export const testSettings = (
  overrides: Partial<SettingsShape> = {},
): SettingsShape => ({
  apiUrl: "https://api.example.test",
  environmentId: "env_01testtesttesttesttesttest",
  apiKey: Redacted.make("dh_test"),
  reportToken: Redacted.make(reportToken),
  signingSecret: Redacted.make(signingSecret),
  retryWaits: [1, 2],
  volume: 1,
  steadySample: 10,
  fetchBudget: 40,
  origin: "https://acme.example.test",
  ...overrides,
});

export const settingsLayer = (overrides: Partial<SettingsShape> = {}) =>
  Layer.succeed(Settings, testSettings(overrides));

/** A moment, from an ISO string. */
export const at = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso);

/** The item at `index`, which the test knows is there. */
export const nth = <A>(items: ReadonlyArray<A>, index: number): A => {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`nothing at ${index}`);
  }
  return item;
};

/**
 * An event of `scenario` (steady's plan, whatever the name) sent at
 * `sentAt`, the `n`th of its minute.
 */
export const eventAt = (
  sentAt: DateTime.Utc,
  n: number,
  scenario: string = steady.name,
): NewEvent => {
  const plan = planOf(steady, {
    body: "json",
    bodyHash: "aaaa",
    waits: [30],
    readApi: true,
  });
  return {
    id: EventIds.make(Schedule.minuteOf(sentAt), scenario, n),
    scenario,
    sentAt,
    deadline: deadlineOf(plan, sentAt),
    plan,
  };
};

/** Keeps an event in the ledger, checked as `verdict` with `finding`. */
export const judged = (
  event: NewEvent,
  verdict: CanaryVerdict,
  finding: string | null,
) =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    yield* ledger.insert([event]);
    const checked: Checked = {
      id: event.id,
      sentAt: event.sentAt,
      revision: 0,
      verdict,
      finding,
      steps: [],
      checkedAt: event.sentAt,
      nextCheckAt: event.sentAt,
      said: null,
      replayedAt: null,
      replayError: null,
      firstAttemptMillis: null,
      repeats: 0,
    };
    yield* ledger.save([checked]);
  });
