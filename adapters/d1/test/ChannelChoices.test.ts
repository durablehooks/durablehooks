/**
 * The Slack channels operators chose (`ChannelChoicesD1`,
 * `notice_channels`), run for real against SQLite in memory with our
 * migrations applied, and the notifier's cache over them
 * (`CachedChannelChoices`):
 *
 * - Nothing chosen reads as none; a choice reads back whole, alerts' own
 *   channel or none; a second choice replaces the first.
 * - The cache answers what it read for 30 seconds, "none" too, and reads
 *   again after; `readNow` always reads, and is kept; a choice made through
 *   it is kept at once.
 * - A read that fails is not kept: the failure is answered, and the next
 *   read asks again.
 */
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { ChannelChoices } from "@durablehooks/notices/application/ChannelChoices";
import {
  ChannelChoice,
  ChosenChannel,
} from "@durablehooks/notices/domain/SlackChannels";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Exit, Layer, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import * as CachedChannelChoices from "../src/CachedChannelChoices.ts";
import * as ChannelChoicesD1 from "../src/ChannelChoicesD1.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import { noticeChannels } from "../src/schema.ts";
import { TestDatabase } from "./support.ts";

const layer = ChannelChoicesD1.layer.pipe(Layer.provideMerge(TestDatabase));

const choice = (
  growth: string,
  alerts: string | null,
  at = "2026-12-01T12:00:00Z",
) =>
  new ChannelChoice({
    revision: 1,
    growth: new ChosenChannel({ id: growth, name: "growth" }),
    alerts:
      alerts === null
        ? null
        : new ChosenChannel({ id: alerts, name: "alerts" }),
    usage:
      alerts === null
        ? null
        : new ChosenChannel({ id: "C0USAGE001", name: "usage" }),
    deploys:
      alerts === null
        ? null
        : new ChosenChannel({ id: "C0DEPLOY01", name: "dplo" }),
    at: DateTime.makeUnsafe(at),
    by: "operator@example.test",
  });

describe("ChannelChoicesD1", () => {
  test("the migration preserves the choice but a rolled-back worker cannot read or replace it", () => {
    using db = new Database(":memory:");
    const migrations = new URL("../migrations/", import.meta.url);
    const apply = (folder: string) =>
      db.run(
        readFileSync(new URL(folder + "/migration.sql", migrations), "utf8"),
      );
    const legacy =
      "INSERT INTO notice_channels(key,growth_id,growth_name,chosen_at,chosen_by) VALUES ('slack','C0GROWTH01','growth',0,'operator@example.test') ON CONFLICT(key) DO UPDATE SET growth_name='old'";
    for (const folder of readdirSync(migrations).sort()) {
      if (!folder.includes("_notice_")) continue;
      apply(folder);
      if (folder.endsWith("_notice_channels")) db.run(legacy);
    }
    expect(
      db.query("SELECT growth_id FROM notice_channels WHERE key='slack'").get(),
    ).toBeNull();
    expect(() => db.run(legacy)).toThrow(
      "Slack routing requires the revision-aware admin",
    );
    expect(
      db.query("SELECT growth_id, revision FROM notice_channels").all(),
    ).toEqual([{ growth_id: "C0GROWTH01", revision: 1 }]);
  });
  it.effect("reads none until a choice is made, then the choice whole", () =>
    Effect.gen(function* () {
      const choices = yield* ChannelChoices;
      expect(yield* choices.read).toEqual(Option.none());

      const apart = choice("C0GROWTH01", "G0ALERTS01");
      yield* choices.choose(apart);
      expect(yield* choices.read).toEqual(Option.some(apart));
      expect(yield* choices.readNow).toEqual(Option.some(apart));
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "only the next revision wins, and the exact earlier destinations survive",
    () =>
      Effect.gen(function* () {
        const choices = yield* ChannelChoices;
        const db = yield* ControlDatabase;
        const first = choice("C0GROWTH01", "G0ALERTS01");
        const second = new ChannelChoice({
          ...choice("C0GROWTH02", null),
          revision: 2,
        });
        expect(yield* choices.choose(second)).toBe(false);
        expect(yield* choices.choose(first)).toBe(true);
        expect(yield* choices.choose(second)).toBe(true);
        expect(
          yield* choices.choose(new ChannelChoice({ ...first, revision: 2 })),
        ).toBe(false);
        expect(yield* choices.readNow).toEqual(Option.some(second));
        const rows = yield* db
          .select()
          .from(noticeChannels)
          .orderBy(noticeChannels.revision);
        expect(rows).toMatchObject([
          {
            revision: 1,
            usageId: "C0USAGE001",
            deploysId: "C0DEPLOY01",
            deploysName: "dplo",
          },
          { revision: 2, usageId: null, deploysId: null },
        ]);
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "the original two-channel row is revision one with deploys off",
    () =>
      Effect.gen(function* () {
        const choices = yield* ChannelChoices;
        const db = yield* ControlDatabase;
        yield* db.insert(noticeChannels).values({
          key: "slack:1",
          growthId: "C0GROWTH01",
          growthName: "growth",
          alertsId: "G0ALERTS01",
          alertsName: "alerts",
          chosenAt: 0,
          chosenBy: "operator@example.test",
        });
        const existing = yield* choices.readNow;
        expect(Option.getOrThrow(existing)).toMatchObject({
          revision: 1,
          growth: { id: "C0GROWTH01" },
          alerts: { id: "G0ALERTS01" },
          usage: null,
          deploys: null,
        });
        const next = new ChannelChoice({
          ...choice("C0GROWTH01", "G0ALERTS01"),
          revision: 2,
        });
        expect(yield* choices.choose(next)).toBe(true);
        expect(yield* choices.readNow).toEqual(Option.some(next));
      }).pipe(Effect.provide(layer)),
  );

  it.effect("a second choice replaces the first, alerts' channel and all", () =>
    Effect.gen(function* () {
      const choices = yield* ChannelChoices;
      yield* choices.choose(choice("C0GROWTH01", "G0ALERTS01"));
      const together = new ChannelChoice({
        ...choice("C0GROWTH02", null, "2026-12-01T13:00:00Z"),
        revision: 2,
      });
      yield* choices.choose(together);

      expect(yield* choices.read).toEqual(Option.some(together));
    }).pipe(Effect.provide(layer)),
  );
});

/** The cache over a store that counts its reads, and can fail. */
const cached = Effect.gen(function* () {
  const stored = yield* Ref.make(Option.none<ChannelChoice>());
  const reads = yield* Ref.make(0);
  const failing = yield* Ref.make(false);
  const readStored = Effect.gen(function* () {
    yield* Ref.update(reads, (n) => n + 1);
    if (yield* Ref.get(failing)) {
      return yield* new PersistenceError({
        operation: "ChannelChoices.read",
        cause: "the database is down",
      });
    }
    return yield* Ref.get(stored);
  });
  const choices = yield* CachedChannelChoices.make(
    ChannelChoices.of({
      read: readStored,
      readNow: readStored,
      choose: (each) =>
        Ref.set(stored, Option.some(each)).pipe(Effect.as(true)),
    }),
  );
  return { choices, stored, reads, failing };
});

describe("CachedChannelChoices", () => {
  it.effect(
    "answers what it read for 30 seconds, none included, then reads again",
    () =>
      Effect.gen(function* () {
        const { choices, stored, reads } = yield* cached;
        expect(yield* choices.read).toEqual(Option.none());

        // Chosen elsewhere, by the admin Worker.
        const made = choice("C0GROWTH01", null);
        yield* Ref.set(stored, Option.some(made));
        yield* TestClock.adjust(Duration.seconds(29));
        expect(yield* choices.read).toEqual(Option.none());
        expect(yield* Ref.get(reads)).toBe(1);

        yield* TestClock.adjust(Duration.seconds(1));
        expect(yield* choices.read).toEqual(Option.some(made));
        expect(yield* Ref.get(reads)).toBe(2);
      }),
  );

  it.effect("readNow always reads, and what it read is kept", () =>
    Effect.gen(function* () {
      const { choices, stored, reads } = yield* cached;
      yield* choices.read;
      const made = choice("C0GROWTH01", null);
      yield* Ref.set(stored, Option.some(made));

      expect(yield* choices.readNow).toEqual(Option.some(made));
      expect(yield* choices.read).toEqual(Option.some(made));
      expect(yield* Ref.get(reads)).toBe(2);
    }),
  );

  it.effect("a choice made through it is kept at once", () =>
    Effect.gen(function* () {
      const { choices, reads } = yield* cached;
      yield* choices.read;
      const made = choice("C0GROWTH01", "G0ALERTS01");
      yield* choices.choose(made);

      expect(yield* choices.read).toEqual(Option.some(made));
      expect(yield* Ref.get(reads)).toBe(1);
    }),
  );

  it.effect("a read that fails is not kept, and the next asks again", () =>
    Effect.gen(function* () {
      const { choices, failing, reads } = yield* cached;
      yield* Ref.set(failing, true);
      expect(Exit.isFailure(yield* Effect.exit(choices.read))).toBe(true);

      yield* Ref.set(failing, false);
      expect(yield* choices.read).toEqual(Option.none());
      expect(yield* Ref.get(reads)).toBe(2);
    }),
  );
});
