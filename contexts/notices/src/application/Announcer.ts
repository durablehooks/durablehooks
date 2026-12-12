/**
 * The notifier's use case: a notice off the queue, posted to its channel.
 * It reads which Slack channel that is (`ChannelChoices`, the operators'
 * choice), looks up what the notice needs (`NoticeFacts`), words it
 * (`Wording.ts`), finds the thread it replies in (`Threading.ts`,
 * `Threads`) and posts it (`Slack`).
 *
 * - Nobody has chosen channels yet: nothing is posted, and the notice is
 *   logged and dropped, as with no Slack. Notices are not kept for a
 *   choice made later. The log line is at info level, so whoever reads the
 *   Worker's logs sees why nothing reaches Slack.
 * - The choice cannot be read: the notice fails, as the database may be
 *   back soon, and the queue tries it again.
 * - The notice that an operator chose channels reads the choice as it is
 *   now, never as the notifier kept it, so it is posted where the new
 *   choice says: that post is the confirmation the choice works.
 *
 * - Deploys read the current route. A start in an earlier channel gets
 *   a neutral edit after delivery, retried independently by the cron job.
 *   An unreadable start fails the outcome before any post.
 * - Otherwise a lookup that fails is logged, and the notice is worded without it:
 *   a notice that reads a little less well is worth more than none. A
 *   thread that cannot be looked up is the same: the notice is posted as a
 *   message of its own.
 * - Slack refusing it for good (`SlackRejected`) is logged as an error and
 *   is the end of it: the notice is dropped, never tried for ever.
 * - Slack not taking it now (`SlackUnavailable`) is the one failure, so
 *   the queue can deliver it again.
 *
 * Once posted, it keeps the thread under the notice's keys, adds the
 * notice's line to the thread's first message and edits it, and forgets a
 * thread the notice closes. Each of these is logged and passed over if it
 * fails: the notice was posted, and posting it again would say it twice.
 * A key not kept means the next notice for it starts a thread of its own;
 * an edit not made leaves the first message as it was. With no Slack,
 * nothing was posted, and nothing is kept.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Clock, Context, DateTime, Effect, Layer, Option } from "effect";
import type { Digest, SecureRandom } from "effect/crypto";
import { Facts } from "../domain/Facts.ts";
import { channelOf, type Notice } from "../domain/Notice.ts";
import { RetireDeploy } from "../domain/RetireDeploy.ts";
import { channelIdOf, chooseAction } from "../domain/SlackChannels.ts";
import { threadingOf } from "../domain/Threading.ts";
import {
  deployTrackingEnded,
  messageOf,
  withNotes,
} from "../domain/Wording.ts";
import { ChannelChoices } from "./ChannelChoices.ts";
import { NoticeFacts } from "./NoticeFacts.ts";
import { Slack, type SlackUnavailable } from "./Slack.ts";
import { type Thread, Threads } from "./Threads.ts";

export class Announcer extends Context.Service<
  Announcer,
  {
    readonly retryRetirements: Effect.Effect<void>;
    readonly announce: (
      notice: Notice,
    ) => Effect.Effect<void, SlackUnavailable | PersistenceError>;
  }
>()("@durablehooks/notices/application/Announcer") {
  static readonly layer = (defer: (job: RetireDeploy) => Effect.Effect<void>) =>
    Layer.effect(
      Announcer,
      Effect.gen(function* () {
        const slack = yield* Slack;
        const crypto = yield* Effect.context<
          SecureRandom.SecureRandom | Digest.Digest
        >();
        const lookups = yield* NoticeFacts;
        const threads = yield* Threads;
        const choices = yield* ChannelChoices;

        /** A step after the post: its failure is logged, and passed over. */
        const passOver =
          (what: string, notice: Notice) =>
          <E>(step: Effect.Effect<void, E>): Effect.Effect<void> =>
            step.pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  `${what}; the notice was posted, and is not posted again`,
                  cause,
                ).pipe(
                  Effect.annotateLogs("durablehooks.notice.kind", notice._tag),
                ),
              ),
            );

        // A pending key survives a failed edit or delete. Retrying it can
        // only edit the original message and never posts another outcome.
        const finish = Effect.fn("Announcer.finishRetirement")(
          function* ({ ref, message }: Thread) {
            const result = yield* slack
              .update(ref, deployTrackingEnded(message))
              .pipe(
                Effect.catchTag("SlackRejected", (error) =>
                  Effect.logWarning(
                    "Slack refused to close the old deployment message",
                  ).pipe(
                    Effect.annotateLogs(
                      "durablehooks.slack.reason",
                      error.reason,
                    ),
                    Effect.as("Refused" as const),
                  ),
                ),
              );
            if (result !== "Skipped") yield* threads.completeRetirement(ref);
          },
          Effect.catchCause((cause) =>
            Effect.logWarning("A deploy edit is still pending", cause),
          ),
        );

        const retryRetirements = threads.retiring.pipe(
          Effect.flatMap((pending) =>
            Effect.forEach(pending, (thread) => finish(thread), {
              discard: true,
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not read pending deploy edits", cause),
          ),
        );

        const announce = Effect.fn("Announcer.announce")(function* (
          notice: Notice,
        ) {
          const channel = channelOf(notice);
          yield* Effect.annotateCurrentSpan({
            "durablehooks.notice.kind": notice._tag,
            "durablehooks.notice.channel": channel,
          });
          const fresh =
            channel === "deploys" ||
            (notice._tag === "OperatorActed" && notice.action === chooseAction);
          const chosen = yield* fresh ? choices.readNow : choices.read;
          if (Option.isNone(chosen)) {
            yield* Effect.logInfo(
              "no Slack channels are chosen (Settings, in the control plane); a notice was not posted",
            ).pipe(
              Effect.annotateLogs("durablehooks.notice.kind", notice._tag),
            );
            return;
          }
          // Where this notice goes now.
          const here = channelIdOf(chosen.value, channel);
          // Deploy notices are opt-in. Never reply in a thread from an old route.
          if (here === null && notice._tag !== "DeployEnded") return;
          const facts = yield* lookups
            .factsFor(notice)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "what a notice needs could not be looked up; it is posted without it",
                  cause,
                ).pipe(Effect.as(Facts.none)),
              ),
            );
          const threading = threadingOf(notice, facts);
          const key = threading.replyTo;
          const found: Option.Option<Thread> =
            key === null
              ? Option.none()
              : notice._tag === "DeployEnded"
                ? yield* threads.find(key)
                : yield* threads
                    .find(key)
                    .pipe(
                      Effect.catchCause((cause) =>
                        Effect.logWarning(
                          "the thread a notice replies in could not be looked up; it is posted as a message of its own",
                          cause,
                        ).pipe(Effect.as(Option.none<Thread>())),
                      ),
                    );
          const thread = Option.filter(
            found,
            (root) => root.ref.channel === here,
          );
          yield* Effect.annotateCurrentSpan(
            "durablehooks.notice.reply",
            Option.isSome(thread),
          );

          // Store an inert snapshot before posting. A new start can replace
          // the live pointer at any time, including while Slack responds.
          const cleanup =
            notice._tag === "DeployEnded" &&
            Option.isSome(found) &&
            found.value.ref.channel !== here
              ? {
                  ...(yield* RetireDeploy.issue.pipe(
                    Effect.provideContext(crypto),
                  )),
                  thread: {
                    ref: found.value.ref,
                    message: deployTrackingEnded(found.value.message),
                    notes: [],
                  },
                }
              : null;
          if (cleanup !== null) {
            yield* threads.open({
              keys: [cleanup.stagedKey],
              ...cleanup.thread,
              at: yield* DateTime.now,
            });
          }
          const discard =
            cleanup === null
              ? Effect.void
              : threads
                  .forget([cleanup.stagedKey], cleanup.thread.ref)
                  .pipe(
                    Effect.catchCause(() =>
                      Effect.logWarning(
                        "An unused deploy snapshot will expire with ordinary threads",
                      ),
                    ),
                  );
          const message = messageOf(notice, facts);
          const posted =
            here === null
              ? Option.none()
              : yield* slack
                  .post(
                    here,
                    message,
                    Option.match(thread, {
                      onNone: () => ({}),
                      onSome: (found) => ({
                        thread: found.ref,
                        broadcast: threading.broadcast,
                      }),
                    }),
                  )
                  .pipe(
                    Effect.catchTag("SlackRejected", (rejected) =>
                      Effect.logError(
                        "Slack refused a notice for good; it is dropped. Check the deployment's bot token, that the app is in the channel (/invite it), and the channels chosen in the control plane.",
                      ).pipe(
                        Effect.annotateLogs({
                          "durablehooks.notice.kind": notice._tag,
                          "durablehooks.slack.status": rejected.status,
                          "durablehooks.slack.reason": rejected.reason,
                        }),
                        Effect.as(Option.none()),
                      ),
                    ),
                    Effect.onError(() => discard),
                  );
          // Off deliberately closes a former start. A refused or skipped
          // post to a configured channel leaves the association intact.
          if (here !== null && Option.isNone(posted)) return yield* discard;
          // The current audience gets the outcome first. Never replay it
          // to retry an edit or deletion in an earlier channel.
          if (cleanup !== null) {
            const move = threads.retire(cleanup.stagedKey);
            yield* here === null
              ? move.pipe(Effect.onError(() => discard))
              : move.pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      "Could not persist the deploy edit. Queuing only the cleanup.",
                      cause,
                    ).pipe(Effect.andThen(defer(cleanup.job))),
                  ),
                );
            yield* finish(cleanup.thread);
          }
          if (Option.isNone(posted)) {
            return;
          }
          const at = DateTime.makeUnsafe(yield* Clock.currentTimeMillis);

          if (threading.anchors.length > 0) {
            // A reply keeps its keys on the thread it went to; a message of
            // its own starts a thread.
            yield* threads
              .open({
                keys: threading.anchors,
                ...Option.match(thread, {
                  onNone: () => ({
                    ref: posted.value,
                    message,
                    notes: [],
                  }),
                  onSome: (found) => found,
                }),
                at,
              })
              .pipe(
                passOver(
                  "the thread a notice started could not be kept",
                  notice,
                ),
              );
          }

          if (threading.note !== null && Option.isSome(thread)) {
            const { ref, message: first, notes } = thread.value;
            const line = threading.note;
            const after = yield* threads.note(ref, line).pipe(
              Effect.map(Option.getOrElse(() => [...notes, line])),
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "a thread's note could not be kept; the first message is edited with it all the same",
                  cause,
                ).pipe(Effect.as([...notes, line])),
              ),
            );
            yield* slack
              .update(ref, withNotes(first, after))
              .pipe(
                Effect.asVoid,
                passOver(
                  "the first message of a thread could not be edited",
                  notice,
                ),
              );
          }

          if (
            threading.closes &&
            threading.replyTo !== null &&
            (notice._tag !== "DeployEnded" || Option.isSome(thread))
          ) {
            yield* threads
              .forget(
                [threading.replyTo],
                Option.getOrUndefined(Option.map(thread, (t) => t.ref)),
              )
              .pipe(passOver("a closed thread could not be forgotten", notice));
          }
        });

        return Announcer.of({ announce, retryRetirements });
      }),
    );
}
