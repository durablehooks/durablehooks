/**
 * The notifier's use case: a notice off the queue, posted to its channel.
 * It looks up what the notice needs (`NoticeFacts`), words it
 * (`Wording.ts`) and posts it (`Slack`).
 *
 * - A lookup that fails is logged, and the notice is worded without it:
 *   a notice that reads a little less well is worth more than none.
 * - Slack refusing it for good (`SlackRejected`) is logged as an error and
 *   is the end of it: the notice is dropped, never tried for ever.
 * - Slack not taking it now (`SlackUnavailable`) is the one failure, so
 *   the queue can deliver it again.
 */
import { Context, Effect, Layer } from "effect";
import { Facts } from "../domain/Facts.ts";
import { channelOf, type Notice } from "../domain/Notice.ts";
import { messageOf } from "../domain/Wording.ts";
import { NoticeFacts } from "./NoticeFacts.ts";
import { Slack, type SlackUnavailable } from "./Slack.ts";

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
        // Where it was posted is not kept yet: nothing replies or edits.
        yield* slack.post(channel, messageOf(notice, facts)).pipe(
          Effect.asVoid,
          Effect.catchTag("SlackRejected", (rejected) =>
            Effect.logError(
              "Slack refused a notice for good; it is dropped. Check the deployment's bot token, that the app is in the channel (/invite it), and the channel IDs.",
            ).pipe(
              Effect.annotateLogs({
                "durablehooks.notice.kind": notice._tag,
                "durablehooks.slack.status": rejected.status,
                "durablehooks.slack.reason": rejected.reason,
              }),
            ),
          ),
        );
      });

      return Announcer.of({ announce });
    }),
  );
}
