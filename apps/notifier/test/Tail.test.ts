/**
 * The notifier's `tail()` handler, called with trace items built as
 * Cloudflare's are: a quiet invocation sends nothing; one with errors
 * sends one notice, grouped, with nothing of the request's headers, body
 * or query in it; an item the handler cannot read is passed over; a
 * queue that fails costs nothing but a warning. Then what each Worker is
 * called (`WorkerNames`), and a batch off the queue (`Messages.makeBatch`):
 * the errors of a whole batch merged into one call, acked together or
 * handed back together, and every other notice handled on its own; once
 * Slack asks to wait, the rest of the batch handed back unasked.
 */
import { describe, expect, test } from "bun:test";
import type * as cf from "@cloudflare/workers-types";
import { Notices } from "@durablehooks/notices/application/Notices";
import { SlackUnavailable } from "@durablehooks/notices/application/Slack";
import {
  type ErrorGroup,
  groupsOf,
} from "@durablehooks/notices/domain/ErrorGroups";
import { ErrorSample } from "@durablehooks/notices/domain/ErrorTrace";
import {
  ErrorsSeen,
  type Notice,
  SignedUp,
} from "@durablehooks/notices/domain/Notice";
import { NoticeMessage } from "@durablehooks/notices-queue/NoticeQueueResource";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import * as Messages from "../src/Messages.ts";
import * as Tail from "../src/Tail.ts";
import * as WorkerNames from "../src/WorkerNames.ts";

const secret = "dh_c2VjcmV0LWtleS10aGF0LW11c3Qtbm90LWxlYWs";

/**
 * A fetch's trace item, as workerd builds one: the event's fields behind
 * getters on a prototype, the request's headers among them.
 */
class FetchTrace {
  readonly scriptName: string | null;
  readonly outcome: string;
  readonly logs: ReadonlyArray<{ level: string; message: unknown }>;
  readonly exceptions: ReadonlyArray<{ name: string; message: string }>;
  readonly #status: number | undefined;
  readonly #url: string;
  constructor(
    scriptName: string | null,
    outcome: string,
    status: number | undefined,
    url: string,
    logs: ReadonlyArray<{ level: string; message: unknown }> = [],
  ) {
    this.scriptName = scriptName;
    this.outcome = outcome;
    this.logs = logs;
    this.exceptions = [];
    this.#status = status;
    this.#url = url;
  }
  get event() {
    const status = this.#status;
    return {
      request: {
        method: "POST",
        url: this.#url,
        headers: { authorization: `Bearer ${secret}`, cookie: "s=1" },
        cf: { city: "Austin" },
      },
      ...(status === undefined ? {} : { response: { status } }),
    };
  }
}

const trace = (item: object) => item as unknown as cf.TraceItem;

const named = WorkerNames.workerOf(
  WorkerNames.namesFrom({
    DURABLEHOOKS_WORKER_API: "durablehooks-prod-api-3f9a",
    DURABLEHOOKS_WORKER_INGEST: "in",
    UNRELATED: "x",
  }),
);

const ok = new FetchTrace(
  "durablehooks-prod-api-3f9a",
  "ok",
  200,
  "https://api.example.test/v1/workspaces",
  [{ level: "log", message: ["[10:00:00.000] INFO (#1): fine"] }],
);

const failed = new FetchTrace(
  "in",
  "ok",
  503,
  `https://in.example.test/in/k3v8q2p4m7x9/stripe?token=${secret}`,
  [
    {
      level: "log",
      message: ["[10:00:00.000] ERROR (#4): request not stored"],
    },
    {
      level: "log",
      message: [
        `PersistenceError: could not write for https://customer.example.com/hook?sig=${secret} with {"card":"4242"} rejected`,
      ],
    },
  ],
);

/** The tail handler, with a queue that records what it was sent. */
const handler = (send?: Notices["Service"]["send"]) => {
  const sent: Array<Notice> = [];
  const notices = Notices.of({
    send: send ?? ((notice) => Effect.sync(() => sent.push(notice))),
  });
  return { handle: Tail.handle({ notices, workerOf: named }), sent };
};

describe("the tail handler", () => {
  it.effect("sends nothing for an invocation that went well", () =>
    Effect.gen(function* () {
      const { handle, sent } = handler();
      yield* handle([trace(ok)]);
      yield* handle([]);
      expect(sent).toEqual([]);
    }),
  );

  it.effect(
    "sends one notice for the errors, grouped, with nothing of the request's",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-01T10:00:00Z"));
        const { handle, sent } = handler();
        yield* handle([trace(ok), trace(failed), trace(failed)]);
        expect(sent).toHaveLength(1);
        const [notice] = sent;
        if (notice?._tag !== "ErrorsSeen") {
          return yield* Effect.die("not an ErrorsSeen");
        }
        expect(notice.at).toEqual(DateTime.makeUnsafe("2026-12-01T10:00:00Z"));
        expect(notice.groups).toHaveLength(1);
        expect(notice.groups[0]?.count).toBe(2);
        expect(notice.groups[0]?.sample).toEqual(
          new ErrorSample({
            worker: "ingest",
            kind: "HTTP 503",
            where: "POST /in/k3v8q2p4m7x9/stripe",
            message:
              "request not stored: PersistenceError: could not write for customer.example.com with {…}",
          }),
        );
        const wire = JSON.stringify(Schema.encodeSync(NoticeMessage)(notice));
        expect(wire).not.toContain(secret.slice(3));
        expect(wire).not.toContain("Bearer");
        expect(wire).not.toContain("cookie");
        expect(wire).not.toContain("Austin");
        expect(wire).not.toContain("/hook");
        expect(wire).not.toContain("4242");
      }),
  );

  it.effect("names a Worker the stack did not name by its script", () =>
    Effect.gen(function* () {
      const { handle, sent } = handler();
      yield* handle([
        trace(
          new FetchTrace(
            "some-script",
            "exceededCpu",
            undefined,
            "https://x.test/",
          ),
        ),
        trace(new FetchTrace(null, "exception", undefined, "https://x.test/")),
      ]);
      const [notice] = sent;
      expect(
        notice?._tag === "ErrorsSeen" &&
          notice.groups.map((group) => [
            group.sample.worker,
            group.sample.kind,
          ]),
      ).toEqual([
        ["some-script", "exceededCpu"],
        ["a Worker", "exception"],
      ]);
    }),
  );

  it.effect(
    "reads the other triggers, and passes over an item it cannot read",
    () =>
      Effect.gen(function* () {
        const { handle, sent } = handler();
        const unreadable = {
          get outcome(): string {
            throw new Error("no");
          },
        };
        yield* handle([
          trace(unreadable),
          trace({
            scriptName: "in",
            outcome: "exception",
            event: { rpcMethod: "claimDelivery" },
            logs: [],
            exceptions: [{ name: "Error", message: "boom" }],
          }),
          trace({
            scriptName: "in",
            outcome: "exception",
            event: { queue: "dispatch", batchSize: 3 },
            logs: [],
            exceptions: [],
          }),
          trace({
            scriptName: "in",
            outcome: "exception",
            event: { cron: "10 * * * *", scheduledTime: 1 },
            logs: [],
            exceptions: [],
          }),
          trace({
            scriptName: "in",
            outcome: "exception",
            event: { scheduledTime: new Date(0) },
            logs: [],
            exceptions: [],
          }),
          trace({
            scriptName: "in",
            outcome: "exception",
            event: { getWebSocketEvent: { webSocketEventType: "close" } },
            logs: [],
            exceptions: [],
          }),
          trace({
            scriptName: "in",
            outcome: "exception",
            event: null,
            logs: [],
            exceptions: [],
          }),
        ]);
        const [notice] = sent;
        expect(
          notice?._tag === "ErrorsSeen" &&
            notice.groups.map((group) => group.sample.where),
        ).toEqual([
          "call claimDelivery",
          "queue dispatch",
          "cron 10 * * * *",
          "alarm",
          "websocket close",
          null,
        ]);
      }),
  );

  it.effect("never fails, even when the queue does", () =>
    Effect.gen(function* () {
      const { handle } = handler(() => Effect.die("the queue fell over"));
      yield* handle([trace(failed)]);
    }),
  );
});

describe("WorkerNames", () => {
  test("reads each Worker's name from the bindings the stack gave", () => {
    expect([
      ...WorkerNames.namesFrom({
        DURABLEHOOKS_WORKER_DISPATCHER: "durablehooks-prod-dispatcher-1",
        DURABLEHOOKS_WORKER_EMPTY: "",
        DURABLEHOOKS_WORKER_NUMBER: 3,
        OTHER: "x",
      }),
    ]).toEqual([["durablehooks-prod-dispatcher-1", "dispatcher"]]);
  });

  test("calls a script by the name it was given, or its own, or a Worker", () => {
    expect(named("durablehooks-prod-api-3f9a")).toBe("api");
    expect(named("in")).toBe("ingest");
    expect(named("elsewhere")).toBe("elsewhere");
    expect(named(null)).toBe("a Worker");
    expect(named("")).toBe("a Worker");
  });
});

const encode = Schema.encodeSync(NoticeMessage);

const seenNotice = (message: string, count: number) =>
  new ErrorsSeen({
    groups: groupsOf(
      Array.from(
        { length: count },
        () =>
          new ErrorSample({
            worker: "api",
            kind: "HTTP 503",
            where: null,
            message,
          }),
      ),
    ),
    at: DateTime.makeUnsafe("2026-12-01T10:00:00Z"),
  });

/** A message off the queue, and what became of it. */
const queued = (notice: Notice | string, attempts = 1) => {
  const settled: Array<string> = [];
  const value: Messages.Message = {
    id: "m",
    body: typeof notice === "string" ? notice : encode(notice),
    attempts,
    ack: () => settled.push("ack"),
    retry: ({ delaySeconds }) => settled.push(`retry in ${delaySeconds}s`),
  };
  return { value, settled };
};

describe("a batch off the queue", () => {
  it.effect(
    "merges the errors of the whole batch into one call, and acks them together",
    () =>
      Effect.gen(function* () {
        const calls: Array<ReadonlyArray<ErrorGroup>> = [];
        const announced: Array<string> = [];
        const handle = Messages.makeBatch({
          announce: (notice) => Effect.sync(() => announced.push(notice._tag)),
          seen: (groups) => Effect.sync(() => calls.push(groups)),
        });
        const a = queued(seenNotice("a", 2));
        const b = queued(seenNotice("a", 3));
        const c = queued(seenNotice("b", 1));
        const signUp = queued(
          new SignedUp({
            userId: "usr_1",
            email: "ada@example.com",
            name: null,
            admission: null,
            at: DateTime.makeUnsafe("2026-12-01T10:00:00Z"),
          }),
        );
        const junk = queued("not a notice");
        yield* handle([a.value, signUp.value, b.value, junk.value, c.value]);

        expect(calls).toHaveLength(1);
        expect(
          calls[0]?.map((group) => [group.sample.message, group.count]),
        ).toEqual([
          ["a", 5],
          ["b", 1],
        ]);
        expect(announced).toEqual(["SignedUp"]);
        for (const each of [a, b, c, signUp, junk]) {
          expect(each.settled).toEqual(["ack"]);
        }
      }),
  );

  it.effect(
    "hands every error back when they could not be said, and drops them out of tries",
    () =>
      Effect.gen(function* () {
        const handle = Messages.makeBatch({
          announce: () => Effect.void,
          seen: () =>
            Effect.fail(
              new SlackUnavailable({
                status: 429,
                retryAfterSeconds: 60,
                reason: "busy",
              }),
            ),
        });
        const fresh = queued(seenNotice("a", 1));
        const tired = queued(seenNotice("b", 1), Messages.maxRetries + 1);
        yield* handle([fresh.value, tired.value]);
        expect(fresh.settled).toEqual(["retry in 60s"]);
        expect(tired.settled).toEqual(["ack"]);
      }),
  );

  it.effect(
    "once Slack asks to wait, hands the rest of the batch back unasked, the errors too, after at least as long",
    () =>
      Effect.gen(function* () {
        const announced: Array<string> = [];
        let seenCalled = false;
        const handle = Messages.makeBatch({
          announce: (notice) =>
            Effect.suspend(() => {
              const email = notice._tag === "SignedUp" ? notice.email : "";
              announced.push(email);
              return email === "limited@example.com"
                ? Effect.fail(
                    new SlackUnavailable({
                      status: 429,
                      retryAfterSeconds: 90,
                      reason: "ratelimited",
                    }),
                  )
                : Effect.void;
            }),
          seen: () => Effect.sync(() => (seenCalled = true)),
        });
        const signUp = (email: string, attempts = 1) =>
          queued(
            new SignedUp({
              userId: "usr_1",
              email,
              name: null,
              admission: null,
              at: DateTime.makeUnsafe("2026-12-01T10:00:00Z"),
            }),
            attempts,
          );
        const first = signUp("first@example.com");
        const limited = signUp("limited@example.com");
        const after = signUp("after@example.com", 6);
        const tired = signUp("tired@example.com", Messages.maxRetries + 1);
        const junk = queued("not a notice");
        const errors = queued(seenNotice("a", 1));
        yield* handle([
          first.value,
          errors.value,
          limited.value,
          after.value,
          tired.value,
          junk.value,
        ]);

        // Slack was asked for the first two only, and never of the errors.
        expect(announced).toEqual(["first@example.com", "limited@example.com"]);
        expect(seenCalled).toBe(false);
        expect(first.settled).toEqual(["ack"]);
        expect(limited.settled).toEqual(["retry in 90s"]);
        // Each waits at least as long as Slack asked, longer by its tries.
        expect(after.settled).toEqual(["retry in 480s"]);
        expect(errors.settled).toEqual(["retry in 90s"]);
        // Out of tries, and not a notice: dropped, as ever.
        expect(tired.settled).toEqual(["ack"]);
        expect(junk.settled).toEqual(["ack"]);
      }),
  );

  it.effect(
    "a failure that asks no wait holds nothing back: the rest of the batch is still asked",
    () =>
      Effect.gen(function* () {
        const announced: Array<string> = [];
        let seenCalled = false;
        const handle = Messages.makeBatch({
          announce: (notice) =>
            Effect.suspend(() => {
              const email = notice._tag === "SignedUp" ? notice.email : "";
              announced.push(email);
              return announced.length === 1
                ? Effect.fail(
                    new SlackUnavailable({
                      status: 503,
                      retryAfterSeconds: null,
                      reason: "down",
                    }),
                  )
                : Effect.void;
            }),
          seen: () => Effect.sync(() => (seenCalled = true)),
        });
        const signUp = (email: string) =>
          queued(
            new SignedUp({
              userId: "usr_1",
              email,
              name: null,
              admission: null,
              at: DateTime.makeUnsafe("2026-12-01T10:00:00Z"),
            }),
          );
        const one = signUp("one@example.com");
        const two = signUp("two@example.com");
        const errors = queued(seenNotice("a", 1));
        yield* handle([one.value, two.value, errors.value]);

        expect(announced).toEqual(["one@example.com", "two@example.com"]);
        expect(seenCalled).toBe(true);
        expect(one.settled).toEqual(["retry in 15s"]);
        expect(two.settled).toEqual(["ack"]);
        expect(errors.settled).toEqual(["ack"]);
      }),
  );

  it.effect("calls nothing for a batch with no errors", () =>
    Effect.gen(function* () {
      let called = false;
      const handle = Messages.makeBatch({
        announce: () => Effect.void,
        seen: () => Effect.sync(() => (called = true)),
      });
      yield* handle([]);
      expect(called).toBe(false);
    }),
  );
});
