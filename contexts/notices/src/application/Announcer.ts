/**
 * The notifier's use case: a notice off the queue, posted to its channel.
 * It looks up what the notice needs (`NoticeFacts`), words it
 * (`Wording.ts`), finds the thread it replies in (`Threading.ts`,
 * `Threads`) and posts it (`Slack`).
 *
 * - A lookup that fails is logged, and the notice is worded without it:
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
import { Clock, Context, DateTime, Effect, Layer, Option } from "effect";
import { Facts } from "../domain/Facts.ts";
import { channelOf, type Notice } from "../domain/Notice.ts";
import { threadingOf } from "../domain/Threading.ts";
import { messageOf, withNotes } from "../domain/Wording.ts";
import { NoticeFacts } from "./NoticeFacts.ts";
import { Slack, type SlackUnavailable } from "./Slack.ts";
import { type Thread, Threads } from "./Threads.ts";

export class Announcer extends Context.Service<
  Announcer,
  {
    readonly announce: (
      notice: Notice,
    ) => Effect.Effect<void, SlackUnavailable>;
  }
>()("@durablehooks/notices/application/Announcer") {
  static readonly layer = Layer.effect(
    Announcer,
    Effect.gen(function* () {
      const slack = yield* Slack;
      const lookups = yield* NoticeFacts;
      const threads = yield* Threads;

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

      const announce = Effect.fn("Announcer.announce")(function* (
        notice: Notice,
      ) {
        const channel = channelOf(notice);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.notice.kind": notice._tag,
          "durablehooks.notice.channel": channel,
        });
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
        // A thread kept in another channel than this notice's now (its
        // setting changed since) is not replied in: the notice starts its
        // own, where the settings send it.
        const here = slack.channelId(channel);
        const thread: Option.Option<Thread> =
          threading.replyTo === null
            ? Option.none()
            : yield* threads.find(threading.replyTo).pipe(
                Effect.map(
                  Option.filter(
                    (found) =>
                      Option.isSome(here) && found.ref.channel === here.value,
                  ),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "the thread a notice replies in could not be looked up; it is posted as a message of its own",
                    cause,
                  ).pipe(Effect.as(Option.none<Thread>())),
                ),
              );
        yield* Effect.annotateCurrentSpan(
          "durablehooks.notice.reply",
          Option.isSome(thread),
        );

        const message = messageOf(notice, facts);
        const posted = yield* slack
          .post(
            channel,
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
                "Slack refused a notice for good; it is dropped. Check the deployment's bot token, that the app is in the channel (/invite it), and the channel IDs.",
              ).pipe(
                Effect.annotateLogs({
                  "durablehooks.notice.kind": notice._tag,
                  "durablehooks.slack.status": rejected.status,
                  "durablehooks.slack.reason": rejected.reason,
                }),
                Effect.as(Option.none()),
              ),
            ),
          );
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
              passOver("the thread a notice started could not be kept", notice),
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
              passOver(
                "the first message of a thread could not be edited",
                notice,
              ),
            );
        }

        if (threading.closes && threading.replyTo !== null) {
          yield* threads
            .forget([threading.replyTo])
            .pipe(passOver("a closed thread could not be forgotten", notice));
        }
      });

      return Announcer.of({ announce });
    }),
  );
}
