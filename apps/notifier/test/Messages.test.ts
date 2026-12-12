/**
 * What the notifier does with each message: a notice posted, or refused by
 * Slack for good, is acked; one Slack cannot take now is retried, later
 * each time and never sooner than Slack asked; one out of tries is dropped;
 * one that is not a notice is dropped at once. Each message is settled on
 * its own.
 */
import { describe, expect, test } from "bun:test";
import { SlackUnavailable } from "@durablehooks/notices/application/Slack";
import { RetireDeploy } from "@durablehooks/notices/domain/RetireDeploy";
import * as QueuedNotices from "@durablehooks/notices-queue/QueuedNotices";
import { SignedUp } from "@durablehooks/notices/domain/Notice";
import { NoticeMessage } from "@durablehooks/notices-queue/NoticeQueueResource";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Redacted, Schema } from "effect";
import * as Messages from "../src/Messages.ts";

const notice = (email: string) =>
  new SignedUp({
    userId: "usr_1",
    email,
    name: null,
    admission: null,
    at: DateTime.makeUnsafe("2026-11-30T12:00:00Z"),
  });

const encode = Schema.encodeSync(NoticeMessage);

/** A message, and what became of it. */
const message = (body: unknown, attempts = 1) => {
  const settled: Array<string> = [];
  const value: Messages.Message = {
    id: "m1",
    body,
    attempts,
    ack: () => settled.push("ack"),
    retry: ({ delaySeconds }) => settled.push(`retry in ${delaySeconds}s`),
  };
  return { value, settled };
};

const busy = (retryAfterSeconds: number | null) =>
  new SlackUnavailable({ status: 429, retryAfterSeconds, reason: "busy" });

describe("Messages", () => {
  it.effect("a raw run ID and Slack reference cannot authorize a cleanup", () =>
    Effect.gen(function* () {
      const raw = message({
        _tag: "RetireDeploy",
        runId: "42:2",
        ref: { channel: "C0GROWTH01", ts: "1764504271.000001" },
      });
      const calls: Array<string> = [];
      yield* Messages.make({
        announce: (job) =>
          Effect.sync(() => {
            calls.push(job._tag);
          }),
      })(raw.value);
      expect(calls).toEqual([]);
      expect(raw.settled).toEqual(["ack"]);
    }),
  );
  it.effect(
    "a database cleanup runs during a Slack wait without lifting the wait",
    () =>
      Effect.gen(function* () {
        const job = new RetireDeploy({ ticket: Redacted.make("A".repeat(43)) });
        const first = message(encode(notice("one@example.test")));
        const cleanup = message(encode(job), Messages.maxRetries + 1);
        const last = message(encode(notice("two@example.test")));
        const calls: Array<string> = [];
        const handle = Messages.makeBatch({
          announce: (value) =>
            Effect.gen(function* () {
              calls.push(value._tag);
              if (value._tag !== "RetireDeploy") return yield* busy(120);
            }),
          seen: () => Effect.void,
        });
        yield* handle([first.value, cleanup.value, last.value]);
        expect(calls).toEqual(["SignedUp", "RetireDeploy"]);
        expect(cleanup.settled).toEqual(["ack"]);
        expect(last.settled).toEqual(["retry in 120s"]);
      }),
  );
  it.effect(
    "a cleanup request survives the queue and retries without carrying a result",
    () =>
      Effect.gen(function* () {
        const sent: Array<unknown> = [];
        const queue = QueuedNotices.make((body) =>
          Effect.sync(() => {
            sent.push(body);
          }),
        );
        const job = new RetireDeploy({
          ticket: Redacted.make("A".repeat(43)),
        });
        yield* queue.send(job);
        expect(sent).toEqual([
          {
            _tag: "RetireDeploy",
            ticket: "A".repeat(43),
          },
        ]);
        const first = message(sent[0]);
        yield* Messages.make({
          announce: () => Effect.fail("database unavailable"),
        })(first.value);
        expect(first.settled).toEqual(["retry in 15s"]);
        const again = message(sent[0], 2);
        yield* Messages.make({
          announce: (received) =>
            Effect.sync(() => {
              expect(received).toEqual(job);
            }),
        })(again.value);
        expect(again.settled).toEqual(["ack"]);
      }),
  );

  it.effect("acks a notice once it is announced", () =>
    Effect.gen(function* () {
      const announced: Array<string> = [];
      const handle = Messages.make({
        announce: (notice) =>
          Effect.sync(() => {
            announced.push(notice._tag === "SignedUp" ? notice.email : "");
          }),
      });
      const { value, settled } = message(encode(notice("ada@example.com")));

      yield* handle(value);

      expect(announced).toEqual(["ada@example.com"]);
      expect(settled).toEqual(["ack"]);
    }),
  );

  it.effect("acks a message that is not a notice, and announces nothing", () =>
    Effect.gen(function* () {
      const handle = Messages.make({
        announce: () => Effect.die(new Error("never asked")),
      });
      for (const body of [null, "text", { _tag: "SignedUp" }]) {
        const { value, settled } = message(body);
        yield* handle(value);
        expect(settled).toEqual(["ack"]);
      }
    }),
  );

  it.effect(
    "retries a notice Slack could not take, or that broke, later each time",
    () =>
      Effect.gen(function* () {
        const failing = Messages.make({
          announce: () => Effect.fail(busy(null)),
        });
        const breaking = Messages.make({
          announce: () => Effect.die(new Error("a bug")),
        });
        const first = message(encode(notice("a@example.com")), 1);
        const third = message(encode(notice("a@example.com")), 3);
        const broke = message(encode(notice("a@example.com")), 2);

        yield* failing(first.value);
        yield* failing(third.value);
        yield* breaking(broke.value);

        expect([first.settled, third.settled, broke.settled]).toEqual([
          ["retry in 15s"],
          ["retry in 60s"],
          ["retry in 30s"],
        ]);
      }),
  );

  it.effect("waits at least as long as Slack asked", () =>
    Effect.gen(function* () {
      const handle = Messages.make({ announce: () => Effect.fail(busy(120)) });
      const { value, settled } = message(encode(notice("a@example.com")), 1);

      yield* handle(value);

      expect(settled).toEqual(["retry in 120s"]);
    }),
  );

  it.effect("drops a notice out of tries", () =>
    Effect.gen(function* () {
      const handle = Messages.make({ announce: () => Effect.fail(busy(null)) });
      const last = message(
        encode(notice("a@example.com")),
        Messages.maxRetries + 1,
      );

      yield* handle(last.value);

      expect(last.settled).toEqual(["ack"]);
    }),
  );
});

describe("Messages.retryDelaySeconds", () => {
  test("doubles from 15 seconds to 15 minutes, about an hour and a quarter in all", () => {
    const delays = Array.from({ length: Messages.maxRetries }, (_, index) =>
      Messages.retryDelaySeconds(index + 1, null),
    );

    expect(delays).toEqual([15, 30, 60, 120, 240, 480, 900, 900, 900, 900]);
    expect(delays.reduce((sum, delay) => sum + delay, 0)).toBe(4545);
  });

  test("never less than Slack asked, however long, up to the queue's longest delay", () => {
    expect(Messages.retryDelaySeconds(1, 45)).toBe(45);
    expect(Messages.retryDelaySeconds(5, 45)).toBe(240);
    expect(Messages.retryDelaySeconds(1, 7200)).toBe(7200);
    expect(Messages.retryDelaySeconds(9, 1200)).toBe(1200);
    // Past 12 hours, as long as the queue takes.
    expect(Messages.retryDelaySeconds(1, 64_800)).toBe(64_800);
    expect(Messages.queueLongestDelaySeconds).toBe(86_400);
    expect(Messages.retryDelaySeconds(9, 100_000)).toBe(
      Messages.queueLongestDelaySeconds,
    );
  });
});
