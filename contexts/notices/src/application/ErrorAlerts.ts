/**
 * The notifier's use case for errors (docs/notices.md, "Errors"): what the
 * tail handler saw, said when it is new and counted when it is not
 * (`seen`), and what kept happening said once an hour (`rollUp`). The
 * rules are in `ErrorGroups.ts`; the rows in `ErrorCooldowns`.
 *
 * **Seen.** Each signature is claimed as new, in one statement only one
 * notifier wins; what is not new is counted on its row. What was claimed
 * is posted (`Announcer`), one message each or one for a flood, and then
 * recorded as said. A post Slack would not take now gives its claims up,
 * so they are new again when the queue delivers the batch once more, and
 * fails, so it does; so does a claim or a count that fails before any
 * post, for the claims already made. A claim that could not be given up stays counted,
 * and the next roll-up says it. A batch that comes round again may count
 * some of its errors twice: counts are for reading at a glance, not
 * billing.
 *
 * **Roll-up.** Every signature counted since it was last said is posted,
 * most first, as a reply in the thread it was first said in (one reply
 * for each thread), and those with no thread kept in one message of their
 * own. Each post that is taken sets its own counts back by as many as it
 * said; one Slack does not take leaves its counts for the next hour, and
 * the others go on. Slack takes about one message a second in a channel,
 * so errors in many threads are that many posts, one after another. Rows
 * silent for their cool-down are forgotten, and their threads with them,
 * so the next time each is new and starts a thread of its own.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Clock, Context, DateTime, Effect, Layer } from "effect";
import {
  type ErrorGroup,
  errorCooldown,
  keyOf,
  listed,
  type NewPost,
  newPostsOf,
  rollUpOf,
  signatureOfKey,
} from "../domain/ErrorGroups.ts";
import { ErrorsRolledUp, NewErrors } from "../domain/Notice.ts";
import { errorKey } from "../domain/Threading.ts";
import { Announcer } from "./Announcer.ts";
import { ErrorCooldowns } from "./ErrorCooldowns.ts";
import type { SlackUnavailable } from "./Slack.ts";
import { type Thread, Threads } from "./Threads.ts";

/** One roll-up post: the errors of one thread, or of none. */
export interface RollUpPost {
  /** The key of the thread it replies in, or null for a message of its own. */
  readonly thread: string | null;
  readonly groups: ReadonlyArray<ErrorGroup>;
}

/**
 * The roll-up's posts: one for each first message the still-happening
 * errors were said under, replying in it (a flood said several under one),
 * and one of those said under none, after them. Each keeps the errors'
 * order, most first.
 */
export const rollUpPostsOf = (
  still: ReadonlyArray<ErrorGroup>,
  threads: ReadonlyMap<string, Thread>,
): ReadonlyArray<RollUpPost> => {
  const byMessage = new Map<
    string,
    { thread: string; groups: Array<ErrorGroup> }
  >();
  const alone: Array<ErrorGroup> = [];
  for (const group of still) {
    const key = errorKey(group.signature);
    const thread = threads.get(key);
    if (thread === undefined) {
      alone.push(group);
      continue;
    }
    const message = `${thread.ref.channel} ${thread.ref.ts}`;
    const post = byMessage.get(message) ?? { thread: key, groups: [] };
    post.groups.push(group);
    byMessage.set(message, post);
  }
  return [
    ...byMessage.values(),
    ...(alone.length === 0 ? [] : [{ thread: null, groups: alone }]),
  ];
};

/** What `seen` did, for its log line and the tests. */
export interface Seen {
  /** The signatures said as new. */
  readonly said: ReadonlyArray<string>;
  /** The signatures only counted. */
  readonly counted: ReadonlyArray<string>;
}

/** What `rollUp` did. */
export interface RolledUp {
  readonly said: ReadonlyArray<string>;
  readonly forgotten: ReadonlyArray<string>;
}

export class ErrorAlerts extends Context.Service<
  ErrorAlerts,
  {
    /**
     * Says what is new of these groups, and counts the rest. Fails when
     * the rows cannot be read or written, or Slack cannot take a post now:
     * then the queue delivers the batch again.
     */
    readonly seen: (
      groups: ReadonlyArray<ErrorGroup>,
    ) => Effect.Effect<Seen, PersistenceError | SlackUnavailable>;

    /**
     * Says what kept happening, and forgets what stopped. Fails only when
     * the rows cannot be read; Slack not taking it is logged.
     */
    readonly rollUp: Effect.Effect<RolledUp, PersistenceError>;
  }
>()("@durablehooks/notices/application/ErrorAlerts") {
  static readonly layer = Layer.effect(
    ErrorAlerts,
    Effect.gen(function* () {
      const announcer = yield* Announcer;
      const rows = yield* ErrorCooldowns;
      const threads = yield* Threads;

      const now = Effect.map(Clock.currentTimeMillis, (millis) =>
        DateTime.makeUnsafe(millis),
      );

      const countsOf = (groups: ReadonlyArray<ErrorGroup>) =>
        groups.map((group) => ({
          key: keyOf(group.signature),
          count: group.count,
        }));

      /**
       * Gives up claims made at `at` and not said, so they are new again;
       * a row counted since is left as it is (`release`). One that cannot
       * be given up is logged: the hourly roll-up says it.
       */
      const giveUp = (groups: ReadonlyArray<ErrorGroup>, at: DateTime.Utc) =>
        Effect.forEach(
          groups,
          (group) =>
            rows
              .release({ key: keyOf(group.signature), at, count: group.count })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "an error's claim could not be given up; the hourly roll-up says it",
                    cause,
                  ),
                ),
              ),
          { discard: true },
        );

      const seen = Effect.fn("ErrorAlerts.seen")(function* (
        groups: ReadonlyArray<ErrorGroup>,
      ) {
        const at = yield* now;
        const staleBefore = DateTime.subtractDuration(at, errorCooldown);
        const fresh: Array<ErrorGroup> = [];
        const counted: Array<string> = [];
        // A claim or a count that fails gives up the claims already made,
        // so the batch's next delivery finds them new, not counted.
        yield* Effect.gen(function* () {
          for (const group of groups) {
            const key = keyOf(group.signature);
            const claimed = yield* rows.claim({
              key,
              sample: group.sample,
              count: group.count,
              at,
              staleBefore,
            });
            if (claimed) {
              fresh.push(group);
            } else {
              yield* rows.count({ key, count: group.count, at });
              counted.push(group.signature);
            }
          }
        }).pipe(Effect.onError(() => giveUp(fresh, at)));
        yield* Effect.annotateCurrentSpan({
          "durablehooks.notice.errors": groups.length,
          "durablehooks.notice.new": fresh.length,
        });

        const said: Array<string> = [];
        const posts = newPostsOf(fresh);
        // What a post says: its one error, or, for a flood, every new one,
        // the listed and the "and N more" alike.
        const coveredBy = (post: NewPost) =>
          post.more === 0 ? post.groups : fresh;
        for (const [index, post] of posts.entries()) {
          yield* announcer
            .announce(
              new NewErrors({ groups: post.groups, more: post.more, at }),
            )
            .pipe(
              Effect.tapError(() =>
                // Give up every claim not yet said, this post's and the
                // ones after it, so the batch's next delivery says them.
                giveUp(posts.slice(index).flatMap(coveredBy), at),
              ),
            );
          const covered = coveredBy(post);
          yield* rows
            .said({ counts: countsOf(covered), at })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "new errors were said, but that could not be recorded; the hourly roll-up says them again",
                  cause,
                ),
              ),
            );
          said.push(...covered.map((group) => group.signature));
        }
        return { said, counted };
      });

      /** Each still-happening error's thread, by its key; none when unreadable. */
      const threadsOf = (still: ReadonlyArray<ErrorGroup>) =>
        still.length === 0
          ? Effect.succeed(new Map<string, Thread>())
          : threads
              .findMany(still.map((group) => errorKey(group.signature)))
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "the errors' threads could not be looked up; the roll-up is posted as a message of its own",
                    cause,
                  ).pipe(
                    Effect.as(
                      new Map<string, Thread>() as ReadonlyMap<string, Thread>,
                    ),
                  ),
                ),
              );

      const rollUp = Effect.gen(function* () {
        const at = yield* now;
        const plan = rollUpOf(yield* rows.list, at);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.notice.still": plan.still.length,
          "durablehooks.notice.forgotten": plan.forget.length,
        });
        const said: Array<string> = [];
        for (const post of rollUpPostsOf(
          plan.still,
          yield* threadsOf(plan.still),
        )) {
          const posted = yield* announcer
            .announce(
              new ErrorsRolledUp({
                groups: post.groups.slice(0, listed),
                more: Math.max(post.groups.length - listed, 0),
                at,
                ...(post.thread === null ? {} : { thread: post.thread }),
              }),
            )
            .pipe(
              Effect.as(true),
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "the errors' roll-up could not be posted; their counts stay for the next hour",
                  cause,
                ).pipe(Effect.as(false)),
              ),
            );
          if (posted) {
            yield* rows.said({ counts: countsOf(post.groups), at });
            said.push(...post.groups.map((group) => group.signature));
          }
        }
        if (plan.forget.length > 0) {
          yield* rows.forget({
            keys: plan.forget,
            before: DateTime.subtractDuration(at, errorCooldown),
          });
          // An error forgotten is new the next time, and starts a thread
          // of its own.
          yield* threads
            .forget(plan.forget.map((key) => errorKey(signatureOfKey(key))))
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "the threads of forgotten errors could not be forgotten; they are, after 30 days",
                  cause,
                ),
              ),
            );
        }
        return { said, forgotten: plan.forget };
      }).pipe(Effect.withSpan("ErrorAlerts.rollUp"));

      return ErrorAlerts.of({ seen, rollUp });
    }),
  );
}
