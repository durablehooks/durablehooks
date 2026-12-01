/**
 * The dashboard's watcher (`services/Watcher.ts`) against a stand-in for
 * the browser's WebSocket, with the test's clock: what it says when it
 * connects and drops, the reads a row and a burst lead to, where it
 * resumes, `missed`, a row sent twice, a kind it does not know, each close
 * code, the heartbeat, the five-second fallback, a hidden tab, when the
 * screens it holds may read (the stream begun, a socket refused, or the
 * hold over), and the socket closed when the environment is no longer
 * shown.
 *
 * The socket is Effect's own, over the stand-in, so what is tested is the
 * code the browser runs, not a copy of it.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Query } from "@effect/ui";
import { Effect, Fiber, Stream } from "effect";
import * as Socket from "effect/socket/Socket";
import { TestClock } from "effect/testing";
import * as WatchRules from "../../src/app/domain/WatchRules.ts";
import { type Signal, Watcher } from "../../src/app/services/Watcher.ts";
import { environmentId, requestId } from "./fixtures.ts";
import * as Frames from "./frames.ts";

type Listener = (event: Socket.WebSocketEvent) => void;

/** A WebSocket the test plays the far end of. */
class StandIn implements Socket.WebSocketLike {
  readyState = 0;
  /** What the page sent: only ever `ping`. */
  readonly sent: Array<string> = [];
  /** The code the page closed it with, if it did. */
  closedWith: number | undefined;
  private readonly listeners = new Map<
    string,
    Set<{ readonly listener: Listener; readonly once: boolean }>
  >();

  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(
    type: string,
    listener: Listener,
    options?: { readonly once?: boolean },
  ) {
    const set = this.listeners.get(type) ?? new Set();
    set.add({ listener, once: options?.once === true });
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener) {
    for (const entry of this.listeners.get(type) ?? []) {
      if (entry.listener === listener) {
        this.listeners.get(type)?.delete(entry);
      }
    }
  }

  close(code?: number) {
    this.closedWith ??= code ?? 1000;
    this.readyState = 3;
  }

  send(data: string | Uint8Array) {
    this.sent.push(String(data));
  }

  private fire(type: string, event: Socket.WebSocketEvent) {
    for (const entry of [...(this.listeners.get(type) ?? [])]) {
      if (entry.once) this.listeners.get(type)?.delete(entry);
      entry.listener(event);
    }
  }

  /** The relay let it in. */
  open() {
    this.readyState = 1;
    this.fire("open", { type: "open" });
  }

  /** The relay sent this text. */
  receive(text: string) {
    this.fire("message", { type: "message", data: text });
  }

  /** The relay closed it with `code`. */
  closeFromServer(code: number) {
    this.readyState = 3;
    this.fire("close", { type: "close", code, reason: "" });
  }

  /** It never opened: refused, or nothing answered. */
  refuse() {
    this.readyState = 3;
    this.fire("error", { type: "error" });
    this.fire("close", { type: "close", code: 1006, reason: "" });
  }
}

/** A page signal the test sets: the tab's visibility. */
const signal = () => {
  let value = true;
  const listeners = new Set<(value: boolean) => void>();
  return {
    get: () => value,
    subscribe: (listener: (value: boolean) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next: boolean) => {
      value = next;
      for (const listener of listeners) listener(next);
    },
  };
};

/** Lets every fiber that can run, run. */
const settle = Effect.gen(function* () {
  for (let i = 0; i < 40; i++) {
    yield* Effect.yieldNow;
  }
});

/** Moves the test's clock, and lets what that wakes run. */
const pass = (duration: Parameters<typeof TestClock.adjust>[0]) =>
  Effect.andThen(TestClock.adjust(duration), settle);

/** How many seconds pass before the `n`th socket is opened. */
const secondsUntil = (sockets: ReadonlyArray<StandIn>, n: number) =>
  Effect.gen(function* () {
    let seconds = 0;
    while (sockets.length < n) {
      if (seconds > 600) {
        throw new Error(`no socket ${n} in ten minutes`);
      }
      yield* pass("1 second");
      seconds++;
    }
    return seconds;
  });

/** Starts watching the test environment, as `EnvironmentPage` does. */
const start = Effect.gen(function* () {
  const sockets: Array<StandIn> = [];
  const visibility = signal();
  const said: Array<Signal> = [];
  const watcher = yield* Watcher.make("http://localhost:4402").pipe(
    Effect.provideService(Socket.WebSocketConstructor, (url) => {
      const socket = new StandIn(url);
      sockets.push(socket);
      return socket;
    }),
  );
  const fiber = yield* watcher.watch(environmentId).pipe(
    Stream.runForEach((signal) => Effect.sync(() => said.push(signal))),
    Effect.provideService(Query.Visibility, visibility),
    Effect.forkScoped,
  );
  yield* settle;
  /** What it said since this was last asked. */
  const told = () => said.splice(0);
  const socket = (index: number) => {
    const found = sockets[index];
    if (found === undefined) {
      throw new Error(`no socket ${index}: ${sockets.length} opened`);
    }
    return found;
  };
  return { sockets, socket, told, visibility, fiber };
});

/** Started, and watching from row `after`, with what that said taken. */
const watchingFrom = (after: number, heartbeatSeconds = 3600) =>
  Effect.gen(function* () {
    const watched = yield* start;
    watched.socket(0).open();
    yield* settle;
    watched
      .socket(0)
      .receive(Frames.text(Frames.watching(after, { heartbeatSeconds })));
    yield* settle;
    watched.told();
    // Past the hold, so nothing it does is left to come.
    yield* pass("1 second");
    return watched;
  });

const live = { _tag: "Freshness", freshness: "live" } as const;
const polling = { _tag: "Freshness", freshness: "polling" } as const;
const ready = { _tag: "Ready" } as const;
const pushed = (
  deliveries: boolean,
  routing: boolean,
  presence = false,
  verification = false,
  requests: WatchRules.Requests = [],
  issues = false,
) =>
  ({
    _tag: "Pushed",
    reads: { deliveries, routing, presence, verification, issues, requests },
  }) as const;
/** The lists, and the pages of these requests. */
const about = (...requests: ReadonlyArray<number>) =>
  pushed(
    true,
    false,
    false,
    false,
    requests.map((n) => requestId(n)),
  );
/** What a stream that starts with a gap behind it reads: everything. */
const everything = { _tag: "Pushed", reads: WatchRules.everything } as const;
/** Routing and verification are read on the same ticks of polling. */
const polled = (deliveries: boolean, routing: boolean) =>
  ({
    _tag: "Polled",
    reads: {
      deliveries,
      routing,
      presence: false,
      verification: routing,
      issues: deliveries,
      requests: "all",
    },
  }) as const;

describe("Watcher", () => {
  it.effect(
    "connects from now, on the page's origin, and is live when the stream starts, the screens cleared to read then and nothing read twice",
    () =>
      Effect.gen(function* () {
        const { socket, told } = yield* start;
        expect(socket(0).url).toBe(
          `ws://localhost:4402/v1/environments/${environmentId}/relay?protocol=1&events=now`,
        );
        // Nothing is pushed yet, and it says so at once: the page may
        // still hold "live" from the watch before this one.
        expect(told()).toEqual([polling]);

        socket(0).open();
        yield* settle;
        socket(0).receive(Frames.text(Frames.watching(7)));
        yield* settle;
        // The page held its screens for this, and reads everything as it
        // shows them: the stream's gap asks for no read of its own.
        expect(told()).toEqual([live, ready]);
        yield* pass("10 seconds");
        expect(told()).toEqual([]);
      }),
  );

  it.effect(
    "a socket slower than the hold: the screens may read without it, and the stream reads everything when it begins",
    () =>
      Effect.gen(function* () {
        const { socket, told } = yield* start;
        told();
        yield* pass(`${WatchRules.holdMillis - 1} millis`);
        expect(told()).toEqual([]);
        yield* pass("1 millis");
        expect(told()).toEqual([ready]);

        socket(0).open();
        yield* settle;
        socket(0).receive(Frames.text(Frames.watching(7)));
        yield* settle;
        // The screens may have read before the stream: its gap is read.
        expect(told()).toEqual([live, everything]);
      }),
  );

  it.effect(
    "a socket refused at first clears the screens to read at once, and only once",
    () =>
      Effect.gen(function* () {
        const { socket, sockets, told } = yield* start;
        told();
        socket(0).refuse();
        yield* settle;
        expect(told()).toEqual([ready]);

        yield* secondsUntil(sockets, 2);
        told();
        socket(1).open();
        yield* settle;
        socket(1).receive(Frames.text(Frames.watching(7)));
        yield* pass("1 second");
        expect(told()).toEqual([live, everything]);
      }),
  );

  it.effect("a row leads to one read, at once, of its request's page", () =>
    Effect.gen(function* () {
      const { socket, told } = yield* watchingFrom(7);
      socket(0).receive(Frames.text(Frames.received(8)));
      yield* settle;
      expect(told()).toEqual([about(1)]);
      yield* pass("5 seconds");
      expect(told()).toEqual([]);
    }),
  );

  it.effect(
    "a change of listener reads presence at once, and moves no cursor",
    () =>
      Effect.gen(function* () {
        const { socket, told, sockets } = yield* watchingFrom(7);
        socket(0).receive(Frames.text(Frames.listenerChanged()));
        yield* settle;
        expect(told()).toEqual([pushed(false, false, true)]);

        // The next connection still asks for the rows after 7.
        socket(0).closeFromServer(4003);
        yield* settle;
        expect(sockets).toHaveLength(2);
        expect(socket(1).url).toContain("events=7");
      }),
  );

  it.effect(
    "a burst leads to two: one at once, and one when the second is over",
    () =>
      Effect.gen(function* () {
        const { socket, told } = yield* watchingFrom(7);
        socket(0).receive(Frames.text(Frames.received(8)));
        yield* settle;
        socket(0).receive(Frames.text(Frames.attempted(9)));
        socket(0).receive(Frames.text(Frames.received(10, 2)));
        socket(0).receive(Frames.text(Frames.routed(11)));
        yield* pass("500 millis");
        socket(0).receive(Frames.text(Frames.attempted(12, 2)));
        yield* settle;
        expect(told()).toEqual([about(1)]);

        yield* pass("500 millis");
        expect(told()).toEqual([
          // The attempts count in issues, so the issues are read too.
          pushed(true, true, false, false, [requestId(1), requestId(2)], true),
        ]);
        yield* pass("5 seconds");
        expect(told()).toEqual([]);
      }),
  );

  it.effect("a row sent twice, and a kind it does not know, read nothing", () =>
    Effect.gen(function* () {
      const { socket, told } = yield* watchingFrom(7);
      socket(0).receive(Frames.text(Frames.received(8)));
      yield* pass("1 second");
      told();

      socket(0).receive(Frames.text(Frames.received(8)));
      socket(0).receive(Frames.text(Frames.unknown(9)));
      // Not a frame of the protocol at all.
      socket(0).receive("not json");
      yield* pass("1 second");
      expect(told()).toEqual([]);

      // The unknown row was passed, so the next resumes after it.
      socket(0).closeFromServer(4003);
      yield* settle;
      expect(told()).toEqual([polling]);
    }),
  );

  it.effect(
    "while it is not up, the screens are polled every five seconds, routing every fifteen",
    () =>
      Effect.gen(function* () {
        const { told } = yield* start;
        yield* pass("5 seconds");
        expect(told()).toEqual([polling, ready, polled(true, false)]);
        yield* pass("5 seconds");
        expect(told()).toEqual([polled(true, false)]);
        yield* pass("5 seconds");
        expect(told()).toEqual([polled(true, true)]);
      }),
  );

  it.effect("while it is up, nothing is polled", () =>
    Effect.gen(function* () {
      const { told } = yield* watchingFrom(7);
      yield* pass("1 minute");
      expect(told()).toEqual([]);
    }),
  );

  it.effect(
    "a drop falls back to polling, connects again from the last row, and reads everything once it is back",
    () =>
      Effect.gen(function* () {
        const { socket, sockets, told } = yield* watchingFrom(7);
        socket(0).receive(Frames.text(Frames.received(8)));
        yield* pass("1 second");
        told();

        socket(0).closeFromServer(1006);
        yield* settle;
        expect(told()).toEqual([polling]);
        // A second, jittered, and it connects again.
        yield* pass("1200 millis");
        expect(sockets).toHaveLength(2);
        expect(socket(1).url).toEndWith("events=8");

        // Polled meanwhile.
        socket(1).refuse();
        yield* pass("5 seconds");
        expect(told()).toEqual([polled(true, false)]);

        // Refused, it waits long before the next: 15 seconds, doubled
        // for the failure before it, and jittered.
        expect(yield* secondsUntil(sockets, 3)).toBeGreaterThanOrEqual(19);
        told();
        socket(2).open();
        yield* settle;
        socket(2).receive(Frames.text(Frames.watching(8)));
        // Within the second a poll may have just taken.
        yield* pass("1 second");
        expect(told()).toEqual([live, everything]);
      }),
  );

  it.effect(
    "4003 connects again at once, from the last row, and reads nothing it will be sent",
    () =>
      Effect.gen(function* () {
        const { socket, sockets, told } = yield* watchingFrom(7);
        socket(0).closeFromServer(4003);
        yield* settle;
        expect(sockets).toHaveLength(2);
        expect(socket(1).url).toEndWith("events=7");
        socket(1).open();
        yield* settle;
        socket(1).receive(Frames.text(Frames.watching(7)));
        yield* settle;
        expect(told()).toEqual([polling, live]);
      }),
  );

  it.effect("missed reads everything again", () =>
    Effect.gen(function* () {
      const { socket, told } = yield* watchingFrom(7);
      socket(0).closeFromServer(4003);
      yield* settle;
      socket(1).open();
      yield* settle;
      socket(1).receive(Frames.text(Frames.watching(900, { missed: true })));
      yield* settle;
      expect(told()).toEqual([polling, live, everything]);
    }),
  );

  it.effect("4005, all the watchers it allows, keeps trying, slowly", () =>
    Effect.gen(function* () {
      const { socket, sockets, told } = yield* start;
      socket(0).open();
      yield* settle;
      socket(0).closeFromServer(4005);
      // 15 seconds, jittered: not a second as after a drop.
      expect(yield* secondsUntil(sockets, 2)).toBeGreaterThanOrEqual(12);
      // It was never live: all it said is what every watch starts with.
      expect(told().filter(({ _tag }) => _tag === "Freshness")).toEqual([
        polling,
      ]);
    }),
  );

  for (const code of [4002, 1007, 1008]) {
    it.effect(
      `${code} stops asking: a reload is the cure, and the screens are polled meanwhile`,
      () =>
        Effect.gen(function* () {
          const { socket, sockets, told } = yield* watchingFrom(7);
          socket(0).closeFromServer(code);
          yield* settle;
          expect(told()).toEqual([{ _tag: "Freshness", freshness: "reload" }]);
          yield* pass("5 seconds");
          expect(told()).toEqual([polled(true, false)]);
          yield* pass("10 minutes");
          expect(sockets).toHaveLength(1);
        }),
    );
  }

  it.effect(
    "beats at the pace it is told, and drops a socket that does not answer",
    () =>
      Effect.gen(function* () {
        const { socket, sockets, told } = yield* watchingFrom(7, 30);
        yield* pass("29 seconds");
        expect(socket(0).sent).toEqual(["ping"]);
        socket(0).receive("pong");
        yield* pass("30 seconds");
        expect(socket(0).sent).toEqual(["ping", "ping"]);
        expect(told()).toEqual([]);

        // No pong within ten seconds: dead, closed, and connected again.
        yield* pass("10 seconds");
        expect(told()[0]).toEqual(polling);
        expect(socket(0).closedWith).toBe(1000);
        yield* pass("1200 millis");
        expect(sockets).toHaveLength(2);
      }),
  );

  it.effect("a hidden tab reads nothing until it is shown again", () =>
    Effect.gen(function* () {
      const { socket, told, visibility } = yield* watchingFrom(7);
      visibility.set(false);
      socket(0).receive(Frames.text(Frames.received(8)));
      yield* pass("1 minute");
      expect(told()).toEqual([]);

      visibility.set(true);
      yield* settle;
      expect(told()).toEqual([about(1)]);
    }),
  );

  it.effect("closes the socket when it is no longer watched", () =>
    Effect.gen(function* () {
      const { socket, sockets, fiber } = yield* watchingFrom(7);
      yield* Fiber.interrupt(fiber);
      expect(socket(0).closedWith).toBe(1000);
      yield* pass("10 minutes");
      expect(sockets).toHaveLength(1);
    }),
  );
});
