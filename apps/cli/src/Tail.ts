/**
 * `dh tail`'s connection: a watcher's socket to the environment's object,
 * through the API, held for as long as the command runs (docs/relay.md,
 * section 1, "Watchers"). What a frame and a close mean is `TailRules.ts`;
 * the socket, the heartbeat, the check before each connection and the
 * waits are `RelaySocket.ts`, shared with `dh listen`.
 *
 * - The first connection asks for rows from now; each later one for the
 *   rows after the last it was told, so nothing between two sockets is
 *   lost, and the cursor outlives every connection.
 * - A row that carries its whole line is printed from the row. One that
 *   does not is read over the API (`read`, the caller's). The reads run
 *   beside the socket, at most `readsAtOnce` at a time, and every line is
 *   printed in the order of the rows, however the reads finish. A read the API
 *   could not answer (a 503, nothing answering) is asked again a few times,
 *   and then said on stderr not to be shown; any other failure is the
 *   command's, and stops it, as a refused credential stops any command.
 * - When it stops of its own accord, what was read is printed first.
 */
import { protocolVersion, WatchFrame } from "@durablehooks/api/Relay";
import {
  Duration,
  Effect,
  Fiber,
  Option,
  Queue,
  Random,
  type Redacted,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import * as RelayRules from "./RelayRules.ts";
import * as RelaySocket from "./RelaySocket.ts";
import * as TailRules from "./TailRules.ts";

/** What happened, for `dh tail` to tell its user. */
export type Event =
  /** The stream started: the first time, or `again` after a reconnect. */
  | { readonly _tag: "Watching"; readonly again: boolean }
  /** Rows asked for will never be sent. */
  | { readonly _tag: "Missed" }
  | {
      readonly _tag: "Lost";
      readonly ending: RelayRules.Ending;
      readonly retryInMillis: number;
    }
  /** A line to print. */
  | { readonly _tag: "Show"; readonly event: TailRules.TailEvent }
  /** The API did not answer for what a row needed: it is not shown. */
  | { readonly _tag: "Unread"; readonly show: TailRules.Show };

export interface Options<E, R> {
  /** The API's base URL, `http://` or `https://`. */
  readonly apiUrl: string;
  readonly environmentId: string;
  readonly token: Option.Option<Redacted.Redacted>;
  /**
   * Reads what a row needs, and says what to print: nothing when what it
   * names is gone, or has moved on.
   */
  readonly read: (
    show: TailRules.Show,
  ) => Effect.Effect<Option.Option<TailRules.TailEvent>, E, R>;
  readonly report: (event: Event) => Effect.Effect<void>;
}

/** The most reads under way at once. */
export const readsAtOnce = 8;

/** How many times a read the API did not answer is made before giving up. */
export const readTries = 4;

const decodeWatch = Schema.decodeUnknownOption(WatchFrame);

/** The watcher's address: the API's, as `ws://` or `wss://`, with the query. */
export const watchUrl = (
  options: { readonly apiUrl: string; readonly environmentId: string },
  cursor: TailRules.Cursor,
): string =>
  RelayRules.relayUrl(options.apiUrl, options.environmentId, {
    protocol: protocolVersion,
    events: TailRules.eventsFrom(cursor),
  });

/**
 * Watches until the relay says to stop, and returns why. `check` is the
 * ordinary API call made before each connection.
 */
export const run = <E, R, E2, R2>(
  options: Options<E, R>,
  check: Effect.Effect<void, E2, R2>,
): Effect.Effect<TailRules.Stop, E | E2, R | R2> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const cursor = yield* Ref.make(TailRules.start);
    const reading = yield* Semaphore.make(readsAtOnce);
    // The reads in the order of their rows, then `None` once it stops.
    // Unbounded, so the socket is never kept waiting by a slow read, and
    // its `pong`s are read in time; the semaphore bounds the reads.
    const lines =
      yield* Queue.unbounded<
        Option.Option<Fiber.Fiber<Option.Option<TailRules.TailEvent>, E>>
      >();

    /** One read, asked again while the API does not answer. */
    const readOne = (show: TailRules.Show) =>
      Effect.gen(function* () {
        let failures = 0;
        while (true) {
          const result = yield* Effect.result(options.read(show));
          if (result._tag === "Success") {
            return result.success;
          }
          if (!RelayRules.isPassing(result.failure)) {
            return yield* Effect.fail(result.failure);
          }
          failures++;
          if (failures >= readTries) {
            yield* options.report({ _tag: "Unread", show });
            return Option.none<TailRules.TailEvent>();
          }
          yield* Effect.sleep(
            Duration.millis(
              RelayRules.backoffMillis(failures - 1, yield* Random.next),
            ),
          );
        }
      });

    const printing = yield* Effect.gen(function* () {
      while (true) {
        const next = yield* Queue.take(lines);
        if (Option.isNone(next)) return;
        const shown = yield* Fiber.join(next.value);
        if (Option.isSome(shown)) {
          yield* options.report({ _tag: "Show", event: shown.value });
        }
      }
    }).pipe(Effect.forkIn(scope));

    let watchedBefore = false;
    const connectOnce = Effect.gen(function* () {
      let watched = false;
      const handle = (text: string, session: RelaySocket.Session) =>
        Effect.gen(function* () {
          const frame = decodeWatch(text);
          if (Option.isNone(frame)) return;
          const [next, step] = TailRules.onFrame(
            yield* Ref.get(cursor),
            frame.value,
          );
          yield* Ref.set(cursor, next);
          switch (step._tag) {
            case "Watching":
              watched = true;
              yield* session.beat(step.heartbeatSeconds);
              yield* options.report({ _tag: "Watching", again: watchedBefore });
              watchedBefore = true;
              if (step.missed) {
                yield* options.report({ _tag: "Missed" });
              }
              return;
            case "Print": {
              // Queued behind any read before it, so the order holds.
              const fiber = yield* Effect.succeed(Option.some(step.event)).pipe(
                Effect.forkIn(scope),
              );
              return yield* Queue.offer(lines, Option.some(fiber));
            }
            case "Show": {
              // Read beside the socket, in the command's scope, so a read
              // outlives the connection it came on; printed in this order.
              const fiber = yield* reading
                .withPermits(1)(readOne(step.show))
                .pipe(Effect.forkIn(scope));
              return yield* Queue.offer(lines, Option.some(fiber));
            }
            case "Skip":
              return;
          }
        });
      const ending = yield* RelaySocket.hold(
        watchUrl(options, yield* Ref.get(cursor)),
        options.token,
        handle,
      );
      return {
        answered: watched,
        ending,
        next: TailRules.after(ending),
      } satisfies RelaySocket.Connected<TailRules.Stop>;
    });

    const watching = RelaySocket.keep({
      connect: connectOnce,
      check,
      lost: (ending, retryInMillis) =>
        options.report({ _tag: "Lost", ending, retryInMillis }),
    });
    // A read that fails stops the command at once, socket and all.
    const stop = yield* Effect.raceFirst(
      watching,
      Fiber.join(printing).pipe(Effect.andThen(Effect.never)),
    );
    yield* Queue.offer(lines, Option.none());
    yield* Fiber.join(printing);
    return stop;
  }).pipe(Effect.scoped);
