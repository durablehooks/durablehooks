/**
 * The `Notices` port on the queue, over a stand-in for the queue: a notice
 * goes on as its JSON form, and a send that fails, breaks or hangs is
 * dropped within its bound, never failing the caller.
 */
import { describe, expect } from "bun:test";
import { SignedUp } from "@durablehooks/notices/domain/Notice";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Exit, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { NoticeMessage } from "../src/NoticeQueueResource.ts";
import * as QueuedNotices from "../src/QueuedNotices.ts";

const notice = new SignedUp({
  userId: "usr_1",
  email: "ada@example.com",
  name: "Ada",
  admission: "listed",
  at: DateTime.makeUnsafe("2026-11-30T12:00:00Z"),
});

describe("QueuedNotices", () => {
  it.effect("puts the notice on the queue as its JSON form", () =>
    Effect.gen(function* () {
      const sent: Array<unknown> = [];
      const notices = QueuedNotices.make((body) =>
        Effect.sync(() => {
          sent.push(body);
        }),
      );

      yield* notices.send(notice);

      expect(sent).toEqual([Schema.encodeSync(NoticeMessage)(notice)]);
      expect(Schema.decodeUnknownSync(NoticeMessage)(sent[0])).toEqual(notice);
    }),
  );

  it.effect("a send that fails or breaks does not fail the caller", () =>
    Effect.gen(function* () {
      const failing = QueuedNotices.make(() => Effect.fail("queue is full"));
      const breaking = QueuedNotices.make(() => Effect.die(new Error("bug")));

      expect(yield* Effect.exit(failing.send(notice))).toEqual(Exit.void);
      expect(yield* Effect.exit(breaking.send(notice))).toEqual(Exit.void);
    }),
  );

  it.effect("a send that hangs is given up on after its bound", () =>
    Effect.gen(function* () {
      const notices = QueuedNotices.make(() => Effect.never);

      const fiber = yield* Effect.forkChild(notices.send(notice));
      yield* TestClock.adjust(QueuedNotices.sendTimeout);

      expect(yield* Fiber.await(fiber)).toEqual(Exit.void);
    }),
  );
});
