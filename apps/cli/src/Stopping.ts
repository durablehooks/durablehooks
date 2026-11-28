/**
 * How a command that runs until Ctrl-C ends: `dh tail`, `dh listen`, and
 * `dh login` while it waits for approval. Ctrl-C is how each is meant to be
 * stopped, so it says on stderr what stopping meant and exits 0, rather than
 * as an interrupted program (130). The end-to-end journeys rely on `dh
 * listen` exiting 0; the others do as it does, so a script sees one rule.
 *
 * The runtime interrupts the program on SIGINT and only then asks the
 * teardown for an exit code, from outside any Effect. So the command marks
 * that it was the one stopped, here, and `teardown` reads the mark: an
 * interruption anywhere else (a short command cut off half way) still exits
 * 130.
 */
import { Cause, Console, Effect, Exit, Runtime } from "effect";

let stoppedByPerson = false;

/**
 * Runs a command that goes on until Ctrl-C. Stopped, it says `said` on
 * stderr, and the program exits 0.
 */
export const untilCtrlC =
  (said: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    self.pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          stoppedByPerson = true;
        }).pipe(Effect.andThen(Console.error(said))),
      ),
    );

/** The runtime's teardown, with a command stopped by its person exiting 0. */
export const teardown: Runtime.Teardown = (exit, onExit) =>
  stoppedByPerson && Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
    ? onExit(0)
    : Runtime.defaultTeardown(exit, onExit);
