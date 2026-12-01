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
 * fails, so it does. A claim that could not be given up stays counted,
 * and the next roll-up says it. A batch that comes round again may count
 * some of its errors twice: counts are for reading at a glance, not
 * billing.
 *
 * **Roll-up.** Every signature counted since it was last said is posted in
 * one message, most first, and its count set back by as many as were
 * said. Slack not taking it leaves the counts as they are, for the next
 * hour. Rows silent for their cool-down are forgotten.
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
} from "../domain/ErrorGroups.ts";
import { ErrorsRolledUp, NewErrors } from "../domain/Notice.ts";
import { Announcer } from "./Announcer.ts";
import { ErrorCooldowns } from "./ErrorCooldowns.ts";
import type { SlackUnavailable } from "./Slack.ts";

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

      const now = Effect.map(Clock.currentTimeMillis, (millis) =>
        DateTime.makeUnsafe(millis),
      );

      const countsOf = (groups: ReadonlyArray<ErrorGroup>) =>
        groups.map((group) => ({
          key: keyOf(group.signature),
          count: group.count,
        }));

      const seen = Effect.fn("ErrorAlerts.seen")(function* (
        groups: ReadonlyArray<ErrorGroup>,
      ) {
        const at = yield* now;
        const staleBefore = DateTime.subtractDuration(at, errorCooldown);
        const fresh: Array<ErrorGroup> = [];
        const counted: Array<string> = [];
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
                Effect.forEach(
                  posts.slice(index).flatMap(coveredBy),
                  (group) =>
                    rows
                      .release({
                        key: keyOf(group.signature),
                        at,
                        count: group.count,
                      })
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "an error's claim could not be given up; the hourly roll-up says it",
                            cause,
                          ),
                        ),
                      ),
                  { discard: true },
                ),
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

      const rollUp = Effect.gen(function* () {
        const at = yield* now;
        const plan = rollUpOf(yield* rows.list, at);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.notice.still": plan.still.length,
          "durablehooks.notice.forgotten": plan.forget.length,
        });
        const said: Array<string> = [];
        if (plan.still.length > 0) {
          const posted = yield* announcer
            .announce(
              new ErrorsRolledUp({
                groups: plan.still.slice(0, listed),
                more: Math.max(plan.still.length - listed, 0),
                at,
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
            yield* rows.said({ counts: countsOf(plan.still), at });
            said.push(...plan.still.map((group) => group.signature));
          }
        }
        if (plan.forget.length > 0) {
          yield* rows.forget({
            keys: plan.forget,
            before: DateTime.subtractDuration(at, errorCooldown),
          });
        }
        return { said, forgotten: plan.forget };
      }).pipe(Effect.withSpan("ErrorAlerts.rollUp"));

      return ErrorAlerts.of({ seen, rollUp });
    }),
  );
}
