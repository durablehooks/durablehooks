/**
 * The port to the threads the notifier keeps in Slack (`Threading.ts`):
 * for each key, the thread's first message (where it is, and what it said
 * as it was posted) and the notes its replies added to it. Kept in the
 * control database, `notice_threads` (`adapters/d1`), which the notifier
 * alone reads and writes.
 *
 * Several keys may name one first message (a person's and each of their
 * workspaces'), and every key of one message carries the same notes.
 *
 * Each method is one statement: the control database holds no
 * transaction. Deploy outcomes require a successful lookup and, when the
 * channel changes, a snapshot of the old start before posting.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, Effect, Layer, Option } from "effect";
import type { RetireDeploy, StagedKey } from "../domain/RetireDeploy.ts";
import type { SlackMessage } from "../domain/SlackMessage.ts";
import type { SlackRef } from "../domain/SlackRef.ts";

/** A thread, as it is kept. */
export interface Thread {
  /** Where its first message is. */
  readonly ref: SlackRef;
  /** The first message as it was posted, before any note. */
  readonly message: SlackMessage;
  /** The lines its replies added to the first message, oldest first. */
  readonly notes: ReadonlyArray<string>;
}

/** A pending edit belongs to one Slack message, even across reruns. */
export const retirementKey = (ref: SlackRef) =>
  `retire:${ref.channel}:${ref.ts}`;

export class Threads extends Context.Service<
  Threads,
  {
    /** The thread a key names, if one is kept. */
    readonly find: (
      key: string,
    ) => Effect.Effect<Option.Option<Thread>, PersistenceError>;

    /** The threads these keys name, by key; a key with none is left out. */
    readonly findMany: (
      keys: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, Thread>, PersistenceError>;

    /**
     * Keeps each key as naming this thread, opened at `at`. A key already
     * naming this thread is left as it is, with its notes; a key naming
     * another is moved to this one, since a message of its own was posted
     * for it and is where its replies now belong.
     */
    readonly open: (input: {
      readonly keys: ReadonlyArray<string>;
      readonly ref: SlackRef;
      readonly message: SlackMessage;
      readonly notes: ReadonlyArray<string>;
      readonly at: DateTime.Utc;
    }) => Effect.Effect<void, PersistenceError>;

    /**
     * Adds a line to the notes of every key of this first message, and
     * answers the notes after; none when no key names it any more.
     */
    readonly note: (
      ref: SlackRef,
      line: string,
    ) => Effect.Effect<Option.Option<ReadonlyArray<string>>, PersistenceError>;

    /** Activate the staged edit once. Unknown or consumed tickets do nothing. */
    readonly retire: (key: StagedKey) => Effect.Effect<void, PersistenceError>;
    /** Forget only deploy keys still pointing at the edited start. */
    readonly completeRetirement: (
      ref: SlackRef,
    ) => Effect.Effect<void, PersistenceError>;
    /** A bounded batch of uncompleted edits. */
    readonly retiring: Effect.Effect<ReadonlyArray<Thread>, PersistenceError>;
    /** With a ref, remove only keys still pointing at that message. */
    readonly forget: (
      keys: ReadonlyArray<string>,
      ref?: SlackRef,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Forgets every ordinary thread key opened before `at`: given its thread then. A
     * thread's keys may have been opened at different times (a person's
     * at sign-up, a workspace's when it was made), and each goes in its
     * own time.
     */
    readonly forgetOpenedBefore: (
      at: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/notices/application/Threads") {
  /** Immediate and deferred moves consume the same ticket. */
  static readonly resumeRetirement = (job: RetireDeploy) =>
    Effect.gen(function* () {
      const threads = yield* Threads;
      yield* threads.retire(yield* job.stagedKey);
    });

  /** Keeps nothing: every notice is a message of its own. */
  static readonly none = Layer.succeed(
    Threads,
    Threads.of({
      find: () => Effect.succeed(Option.none()),
      findMany: () => Effect.succeed(new Map()),
      open: () => Effect.void,
      note: () => Effect.succeed(Option.none()),
      retire: () => Effect.void,
      completeRetirement: () => Effect.void,
      retiring: Effect.succeed([]),
      forget: () => Effect.void,
      forgetOpenedBefore: () => Effect.void,
    }),
  );
}
