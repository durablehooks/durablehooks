/**
 * The dashboard's watcher: one socket to an environment's change log, held
 * for as long as the environment is shown (docs/relay.md, section 1,
 * "Watchers"), and the one place that decides how fresh the screens are
 * kept. `EnvironmentPage` runs `watch` as a Subscription and turns what it
 * says into reads; nothing else opens a socket or polls.
 *
 * `watch` says four things:
 *
 * - `Freshness`: whether what happens is pushed (`live`), or the screens
 *   must ask (`polling`), or the page must be reloaded to be pushed to
 *   again (`reload`). Said once per change.
 * - `Ready`: the screens may read. Said once per watch: when the first
 *   stream begins, when the first connection ends without one, or after
 *   `WatchRules.holdMillis`, whichever is first. The page holds its
 *   screens until then and reads everything as it shows them, so the
 *   first stream's gap is not read a second time: a stream that begins
 *   before `Ready` asks for no read. One that begins after it (the
 *   socket was slow, or failed first) reads everything, as any stream
 *   with a gap behind it does, since the screens may have read before it.
 * - `Pushed`: rows arrived, and these must be read again. At most one a
 *   second: the first at once, then whatever came in that second at its
 *   end (`WatchRules.readEveryMillis`).
 * - `Polled`: the socket is not up, and it is time to ask again, every five
 *   seconds, as the screens did before there was a socket. Never while it
 *   is up: then the queries' own slow safety read is all.
 *
 * Neither is said while the tab is hidden or the browser offline (the
 * query cache's own signals): reads owed meanwhile are said when it is
 * back, and the cache reads anything stale itself then. The socket stays
 * up, so nothing is missed.
 *
 * What a frame or a close means is `WatchRules.ts`; this opens, beats and
 * waits. The socket is Effect's (`effect/socket/Socket`), made with
 * whatever `WebSocketConstructor` the page provides: the browser's own in
 * `main.ts`, a stand-in in the tests. It needs no credential from script:
 * it is the page's own origin, so the browser sends the session cookie,
 * and with sign-in off there is nothing to send.
 */
import {
  ping,
  pong,
  pongWithinSeconds,
  WatchFrame,
} from "@durablehooks/api/Relay";
import { Query } from "@effect/ui";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Random,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import * as Socket from "effect/socket/Socket";
import * as WatchRules from "../domain/WatchRules.ts";

/** What the watcher says to the page that shows the environment. */
export type Signal =
  | {
      readonly _tag: "Freshness";
      readonly freshness: WatchRules.Freshness;
    }
  | { readonly _tag: "Ready" }
  | { readonly _tag: "Pushed"; readonly reads: WatchRules.Reads }
  | { readonly _tag: "Polled"; readonly reads: WatchRules.Reads };

const decodeFrame = Schema.decodeUnknownOption(WatchFrame);

class Silent extends Schema.TaggedError<Silent>()("Silent", {}) {}

/** What the reads wait on: what is owed, and whether it is worth reading now. */
interface Owed {
  readonly pushed: WatchRules.Reads;
  readonly polled: WatchRules.Reads;
  /** The tab is visible and the browser online. */
  readonly present: boolean;
}

/**
 * Watches one environment, from the page at `origin`, until the stream is
 * no longer run.
 */
const watch = (
  origin: string,
  environmentId: string,
): Stream.Stream<Signal, never, Socket.WebSocketConstructor> =>
  Stream.callback<Signal, never, Socket.WebSocketConstructor>((out) =>
    Effect.gen(function* () {
      const say = (signal: Signal) => Queue.offer(out, signal);
      const context = yield* Effect.context<never>();
      const visibility = Context.get(context, Query.Visibility);
      const connectivity = Context.get(context, Query.Connectivity);
      const isPresent = () => visibility.get() && connectivity.get();

      const owed = yield* SubscriptionRef.make<Owed>({
        pushed: WatchRules.nothing,
        polled: WatchRules.nothing,
        present: isPresent(),
      });
      const freshness = yield* Ref.make<WatchRules.Freshness>("polling");
      // Said at the start of every watch, not only on a change: the page
      // keeps what the last watch said (another environment's, or this
      // one's before its subscription was dropped and begun again), and
      // "Live" from then must not outlast the socket it was said of.
      yield* say({ _tag: "Freshness", freshness: "polling" });

      // Follow the page's signals for as long as it is watched.
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const update = () =>
            SubscriptionRef.update(owed, (now) => ({
              ...now,
              present: isPresent(),
            })).pipe(Effect.runFork);
          const offVisibility = visibility.subscribe(update);
          const offConnectivity = connectivity.subscribe(update);
          return () => {
            offVisibility();
            offConnectivity();
          };
        }),
        (off) => Effect.sync(off),
      );

      // `Ready`, said once: true when this call said it.
      const ready = yield* Ref.make(false);
      const sayReady = Effect.flatMap(Ref.getAndSet(ready, true), (was) =>
        was ? Effect.succeed(false) : Effect.as(say({ _tag: "Ready" }), true),
      );

      const become = (next: WatchRules.Freshness) =>
        Effect.flatMap(Ref.getAndSet(freshness, next), (was) =>
          was === next
            ? Effect.void
            : say({ _tag: "Freshness", freshness: next }),
        );

      const owe = (kind: "pushed" | "polled", reads: WatchRules.Reads) =>
        WatchRules.isNothing(reads)
          ? Effect.void
          : SubscriptionRef.update(owed, (now) => ({
              ...now,
              [kind]: WatchRules.merge(now[kind], reads),
            }));

      // The reads: said when something is owed and the page is there to
      // show it, then nothing for a second, so a burst is read twice.
      const reading = Effect.gen(function* () {
        while (true) {
          yield* SubscriptionRef.changes(owed).pipe(
            Stream.filter(
              (now) =>
                now.present &&
                !(
                  WatchRules.isNothing(now.pushed) &&
                  WatchRules.isNothing(now.polled)
                ),
            ),
            Stream.runHead,
          );
          const taken = yield* SubscriptionRef.modify(
            owed,
            (now) =>
              [
                now,
                {
                  ...now,
                  pushed: WatchRules.nothing,
                  polled: WatchRules.nothing,
                },
              ] as const,
          );
          yield* say(
            WatchRules.isNothing(taken.pushed)
              ? { _tag: "Polled", reads: taken.polled }
              : {
                  _tag: "Pushed",
                  reads: WatchRules.merge(taken.pushed, taken.polled),
                },
          );
          yield* Effect.sleep(Duration.millis(WatchRules.readEveryMillis));
        }
      });

      // The fallback: while nothing is pushed, ask every few seconds.
      const polling = Effect.gen(function* () {
        let tick = 0;
        while (true) {
          yield* Effect.sleep(Duration.seconds(WatchRules.pollEverySeconds));
          tick++;
          if ((yield* Ref.get(freshness)) !== "live") {
            yield* owe("polled", WatchRules.pollReads(tick));
          }
        }
      });

      // One connection, from opening it to how it ended, and whether it
      // began to watch.
      const cursor = yield* Ref.make(WatchRules.start);
      const connectOnce = Effect.gen(function* () {
        const socket = yield* Socket.makeWebSocket(
          WatchRules.watchUrl(origin, environmentId, yield* Ref.get(cursor)),
          { openTimeout: Duration.seconds(10) },
        );
        const opened = yield* Socket.readerString(socket).pipe(Effect.result);
        if (opened._tag === "Failure") {
          return {
            watched: false,
            ending: { _tag: "NotOpened" } satisfies WatchRules.Ending,
          };
        }
        const pull = opened.success;
        const writer = yield* socket.writer;
        const pace = yield* Deferred.make<number>();
        let watched = false;
        let answered: Deferred.Deferred<void> | undefined;

        const handle = (text: string) =>
          Effect.gen(function* () {
            const frame = decodeFrame(text);
            // A frame this build cannot read says nothing it can act on.
            if (Option.isNone(frame)) return;
            const [next, step] = WatchRules.onFrame(
              yield* Ref.get(cursor),
              frame.value,
            );
            yield* Ref.set(cursor, next);
            switch (step._tag) {
              case "Watching":
                watched = true;
                yield* Deferred.succeed(pace, step.heartbeatSeconds);
                yield* become("live");
                // The screens were held for this stream, and read
                // everything as they are shown: its gap is read then.
                if (yield* sayReady) return;
                return yield* owe("pushed", step.reads);
              case "Read":
                return yield* owe("pushed", step.reads);
              case "Skip":
                return;
            }
          });

        const listening = Effect.gen(function* () {
          while (true) {
            for (const text of yield* pull) {
              if (text === pong) {
                if (answered !== undefined) {
                  yield* Deferred.succeed(answered, void 0);
                }
              } else {
                yield* handle(text);
              }
            }
          }
        });

        const heartbeat = Effect.gen(function* () {
          const seconds = yield* Deferred.await(pace);
          while (true) {
            yield* Effect.sleep(Duration.seconds(seconds));
            const pongCame = yield* Deferred.make<void>();
            answered = pongCame;
            yield* writer.write(ping).pipe(Effect.ignore);
            yield* Deferred.await(pongCame).pipe(
              Effect.timeoutOrElse({
                duration: Duration.seconds(pongWithinSeconds),
                orElse: () => Effect.fail(new Silent()),
              }),
            );
          }
        });

        const ending = yield* Effect.raceFirst(listening, heartbeat).pipe(
          Effect.as<WatchRules.Ending>({ _tag: "Silent" }),
          Effect.catch((error): Effect.Effect<WatchRules.Ending> =>
            Effect.succeed(
              error._tag === "Silent"
                ? { _tag: "Silent" }
                : {
                    _tag: "Closed",
                    code:
                      error.reason._tag === "SocketCloseError"
                        ? error.reason.code
                        : 1006,
                  },
            ),
          ),
        );
        return { watched, ending };
      }).pipe(Effect.scoped);

      const connecting = Effect.gen(function* () {
        let failures = 0;
        while (true) {
          const { watched, ending } = yield* connectOnce;
          // Refused, or never opened: the screens are not held for it.
          yield* sayReady;
          failures = WatchRules.failuresAfter(failures, watched);
          yield* Ref.update(cursor, (now) =>
            WatchRules.afterEnding(now, ending),
          );
          const next = WatchRules.after(ending);
          if (next._tag === "Stop") {
            return yield* become("reload");
          }
          yield* become("polling");
          if (next.wait !== "none") {
            const wait = WatchRules.waitMillis(
              next.wait,
              failures,
              yield* Random.next,
            );
            failures++;
            yield* Effect.sleep(Duration.millis(wait));
          }
        }
      });

      // A socket slower than this is not waited for.
      const holding = Effect.andThen(
        Effect.sleep(Duration.millis(WatchRules.holdMillis)),
        sayReady,
      );

      yield* Effect.forkScoped(reading);
      yield* Effect.forkScoped(polling);
      yield* Effect.forkScoped(holding);
      yield* Effect.forkScoped(connecting);
    }),
  );

export class Watcher extends Context.Service<
  Watcher,
  {
    /**
     * Watches an environment for as long as the stream is run: closing it
     * closes the socket.
     */
    readonly watch: (environmentId: string) => Stream.Stream<Signal>;
  }
>()("@durablehooks/web/app/Watcher") {
  /** The watcher of the page at `origin`, with the sockets it is given. */
  static readonly make = (origin: string) =>
    Effect.gen(function* () {
      const constructor = yield* Socket.WebSocketConstructor;
      return Watcher.of({
        watch: (environmentId) =>
          watch(origin, environmentId).pipe(
            Stream.provideService(Socket.WebSocketConstructor, constructor),
          ),
      });
    });

  /** The watcher of this page, on its own origin. */
  static readonly layer = Layer.effect(
    Watcher,
    Effect.suspend(() => Watcher.make(globalThis.location.origin)),
  );
}
