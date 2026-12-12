/**
 * The notifier's threads (`ThreadsD1`, `notice_threads`), run for real
 * against SQLite in memory with our migrations applied:
 *
 * - A thread opened is found by each of its keys, its first message and
 *   notes as they were kept; a key with none is not found.
 * - Opening a key already naming the thread leaves it, notes and all;
 *   opening it on another message moves it there.
 * - A note is added to every key of its message, and the notes after are
 *   answered; a message no key names any more answers none.
 * - Forgetting removes only the keys given, or those opened before a
 *   moment.
 * - Lists of keys longer than a statement may bind are one statement.
 */
import { describe, expect } from "bun:test";
import { Threads } from "@durablehooks/notices/application/Threads";
import {
  Context,
  Section,
  SlackMessage,
} from "@durablehooks/notices/domain/SlackMessage";
import { RetireDeploy } from "@durablehooks/notices/domain/RetireDeploy";
import { SlackRef } from "@durablehooks/notices/domain/SlackRef";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer, Option, Redacted } from "effect";
import { Digest } from "effect/crypto";
import * as ThreadsD1 from "../src/ThreadsD1.ts";
import { TestDatabase } from "./support.ts";

const layer = Layer.merge(
  Digest.layerWebCrypto,
  ThreadsD1.layer.pipe(Layer.provide(TestDatabase)),
);

const at = (iso: string) => DateTime.makeUnsafe(iso);

const job = new RetireDeploy({ ticket: Redacted.make("A".repeat(43)) });
const signUp = new SlackRef({ channel: "C0GROWTH01", ts: "1764504271.000100" });
const other = new SlackRef({ channel: "C0GROWTH01", ts: "1764504999.000200" });

const message = new SlackMessage({
  text: "New sign-up: ada@example.com",
  blocks: [
    new Section({ text: "New sign-up: ada@example.com" }),
    new Context({ elements: ["account `usr_1` · 2026-12-01 09:00 UTC"] }),
  ],
});

const openSignUp = Effect.flatMap(Threads, (threads) =>
  threads.open({
    keys: ["person:usr_1"],
    ref: signUp,
    message,
    notes: [],
    at: at("2026-12-01T09:00:00Z"),
  }),
);

describe("ThreadsD1", () => {
  it.effect(
    "closing an earlier Slack message cannot remove a replacement",
    () =>
      Effect.gen(function* () {
        const threads = yield* Threads;
        const keys = ["deploy:42:2"];
        const start = {
          keys,
          message,
          notes: [],
          at: at("2026-12-01T10:00:00Z"),
        };
        yield* threads.open({ ...start, ref: signUp });
        yield* threads.open({ ...start, ref: other });
        yield* threads.retire(yield* job.stagedKey);
        expect(yield* threads.retiring).toEqual([]);
        yield* threads.forget(keys, signUp);
        expect(
          Option.getOrThrow(yield* threads.find("deploy:42:2")).ref,
        ).toEqual(other);
        yield* threads.forget(keys, other);
        expect(yield* threads.find("deploy:42:2")).toEqual(Option.none());
      }).pipe(Effect.provide(layer)),
  );
  it.effect(
    "a pending edit survives a replacement and clears only its own message",
    () =>
      Effect.gen(function* () {
        const threads = yield* Threads;
        const key = "deploy:42:2";
        const start = {
          keys: [key],
          message,
          notes: [],
          at: at("2026-12-01T10:00:00Z"),
        };
        yield* threads.open({ ...start, ref: signUp });
        yield* threads.open({
          ...start,
          keys: [yield* job.stagedKey],
          ref: signUp,
        });
        yield* threads.retire(
          yield* new RetireDeploy({ ticket: Redacted.make("B".repeat(43)) })
            .stagedKey,
        );
        expect(yield* threads.retiring).toEqual([]);
        yield* threads.open({
          ...start,
          ref: other,
          at: at("2027-01-04T12:00:00Z"),
        });
        yield* threads.retire(yield* job.stagedKey);
        yield* threads.forgetOpenedBefore(at("2027-01-03T12:00:00Z"));
        expect(yield* threads.retiring).toEqual([
          { ref: signUp, message, notes: [] },
        ]);
        yield* threads.completeRetirement(signUp);
        yield* threads.retire(yield* job.stagedKey);
        expect(yield* threads.retiring).toEqual([]);
        expect(Option.getOrThrow(yield* threads.find(key)).ref).toEqual(other);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("finds a thread by each of its keys, as it was kept", () =>
    Effect.gen(function* () {
      const threads = yield* Threads;
      yield* openSignUp;
      yield* threads.open({
        keys: ["workspace:org_1", "workspace:org_2"],
        ref: signUp,
        message,
        notes: ["Made workspace Acme"],
        at: at("2026-12-01T09:05:00Z"),
      });

      const found = yield* threads.find("person:usr_1");
      expect(Option.map(found, (thread) => thread.ref)).toEqual(
        Option.some(signUp),
      );
      expect(Option.map(found, (thread) => thread.message)).toEqual(
        Option.some(message),
      );
      expect(
        Option.map(yield* threads.find("workspace:org_2"), (t) => t.notes),
      ).toEqual(Option.some(["Made workspace Acme"]));
      expect(yield* threads.find("person:usr_2")).toEqual(Option.none());

      const many = yield* threads.findMany([
        "person:usr_1",
        "workspace:org_1",
        "never",
      ]);
      expect([...many.keys()].sort()).toEqual([
        "person:usr_1",
        "workspace:org_1",
      ]);
      expect(many.get("workspace:org_1")?.ref).toEqual(signUp);
      expect(yield* threads.findMany([])).toEqual(new Map());
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "leaves a key already naming the thread as it is, and moves one naming another",
    () =>
      Effect.gen(function* () {
        const threads = yield* Threads;
        yield* openSignUp;
        yield* threads.note(signUp, "Made workspace Acme");

        // The same message again: the key and its notes stay.
        yield* threads.open({
          keys: ["person:usr_1", "person:usr_1"],
          ref: signUp,
          message,
          notes: [],
          at: at("2026-12-01T10:00:00Z"),
        });
        expect(
          Option.map(yield* threads.find("person:usr_1"), (t) => t.notes),
        ).toEqual(Option.some(["Made workspace Acme"]));

        // Another message: the key moves to it.
        const fresh = new SlackMessage({ text: "again", blocks: [] });
        yield* threads.open({
          keys: ["person:usr_1"],
          ref: other,
          message: fresh,
          notes: [],
          at: at("2026-12-01T11:00:00Z"),
        });
        const moved = yield* threads.find("person:usr_1");
        expect(Option.map(moved, (t) => [t.ref, t.message, t.notes])).toEqual(
          Option.some([other, fresh, []]),
        );
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "adds a note to every key of its message, and answers the notes after",
    () =>
      Effect.gen(function* () {
        const threads = yield* Threads;
        yield* openSignUp;
        yield* threads.open({
          keys: ["workspace:org_1"],
          ref: signUp,
          message,
          notes: [],
          at: at("2026-12-01T09:05:00Z"),
        });
        yield* threads.open({
          keys: ["finding:canary"],
          ref: other,
          message,
          notes: [],
          at: at("2026-12-01T09:05:00Z"),
        });

        expect(yield* threads.note(signUp, "Made workspace Acme")).toEqual(
          Option.some(["Made workspace Acme"]),
        );
        // Text that looks like JSON is kept as text.
        expect(yield* threads.note(signUp, '["not", "a list"]')).toEqual(
          Option.some(["Made workspace Acme", '["not", "a list"]']),
        );
        for (const key of ["person:usr_1", "workspace:org_1"]) {
          expect(
            Option.map(yield* threads.find(key), (t) => t.notes.length),
          ).toEqual(Option.some(2));
        }
        expect(
          Option.map(yield* threads.find("finding:canary"), (t) => t.notes),
        ).toEqual(Option.some([]));

        const nobody = new SlackRef({ channel: "C0GROWTH01", ts: "1.000001" });
        expect(yield* threads.note(nobody, "lost")).toEqual(Option.none());
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "forgets only the keys given, or those opened before a moment",
    () =>
      Effect.gen(function* () {
        const threads = yield* Threads;
        yield* openSignUp;
        yield* threads.open({
          keys: ["workspace:org_1", "finding:canary"],
          ref: other,
          message,
          notes: [],
          at: at("2026-12-02T09:00:00Z"),
        });

        yield* threads.forget(["finding:canary", "never"]);
        yield* threads.forget([]);
        expect(Option.isNone(yield* threads.find("finding:canary"))).toBe(true);
        expect(Option.isSome(yield* threads.find("workspace:org_1"))).toBe(
          true,
        );

        yield* threads.forgetOpenedBefore(at("2026-12-02T00:00:00Z"));
        expect(Option.isNone(yield* threads.find("person:usr_1"))).toBe(true);
        expect(Option.isSome(yield* threads.find("workspace:org_1"))).toBe(
          true,
        );
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "opens, finds and forgets more keys than a statement may bind, in one",
    () =>
      Effect.gen(function* () {
        const threads = yield* Threads;
        const keys = Array.from({ length: 150 }, (_, n) => `error:${n}`);
        yield* threads.open({
          keys,
          ref: signUp,
          message,
          notes: [],
          at: at("2026-12-01T09:00:00Z"),
        });
        expect((yield* threads.findMany(keys)).size).toBe(150);
        yield* threads.forget(keys);
        expect((yield* threads.findMany(keys)).size).toBe(0);
      }).pipe(Effect.provide(layer)),
  );
});
