/** Post a mapped GitHub notification once, threading recoveries under failures. */
import { Slack } from "@durablehooks/notices/application/Slack";
import {
  Context,
  Section,
  SlackMessage,
} from "@durablehooks/notices/domain/SlackMessage";
import { SlackRef } from "@durablehooks/notices/domain/SlackRef";
import { Clock, Duration, Effect, Option } from "effect";
import { HttpServerResponse as Response } from "effect/http";
import type {
  Notification,
  Repository,
} from "@durablehooks/routing/domain/GitHub";
import { Ledger, Thread } from "./Ledger.ts";
import * as SlackApi from "./SlackApi.ts";
const accepted = Response.empty({ status: 204 });
const retry = Response.empty({ status: 503 });
export const announce = Effect.fn("Slack.announce")(function* (
  settings: {
    repository: Repository;
    environment: string;
    channel: string;
    scope?: string;
  },
  notice: Notification,
  request: Option.Option<string>,
) {
  const { repository, environment, channel } = settings;
  const ledger = yield* Ledger;
  const slack = yield* Slack;
  // Keep the original independent Worker ledger compatible. The shared deployment scopes every claim and thread.
  const repo = settings.scope
    ? [settings.scope, repository.toLowerCase()]
    : repository.toLowerCase();
  const key = JSON.stringify([repo, notice.key]);
  const thread =
    notice.threadKey && JSON.stringify([repo, channel, notice.threadKey]);
  const claim = yield* ledger.claim(key, thread);
  if (claim === "sent") return accepted;
  if (claim === "busy") return retry;
  const parent = thread
    ? Option.getOrUndefined(yield* ledger.thread(thread))
    : undefined;
  // A late rerun cannot close a newer failure. A second success without
  // another failure has nothing to recover.
  if (
    notice.attempt !== undefined &&
    ((parent?.attempt ?? 0) >= notice.attempt ||
      (notice.recovery && (!parent || parent.recovered)))
  ) {
    yield* ledger.release(key, claim.token);
    return accepted;
  }

  const links = notice.key.startsWith("polar:")
    ? []
    : [`<${notice.url}|Open on GitHub>`];
  if (Option.isSome(request))
    links.push(
      `<https://durablehooks.com/app/env/${environment}/requests/${request.value}|Inspect webhook>`,
    );
  const message = new SlackMessage({
    text: notice.text,
    blocks: [
      new Section({ text: notice.text }),
      ...(links.length ? [new Context({ elements: links })] : []),
    ],
  });
  // The parent read may have stalled. Only start a post if the lease
  // still covers the entire Slack timeout. A retry reads the thread anew.
  const remaining = claim.leaseUntilMillis - (yield* Clock.currentTimeMillis);
  if (remaining <= Duration.toMillis(SlackApi.timeout)) {
    yield* ledger.release(key, claim.token);
    return retry;
  }
  const posted = yield* slack
    .post(channel, message, {
      thread: parent && new SlackRef({ channel, ts: parent.ts }),
    })
    .pipe(
      Effect.catchTag("SlackRejected", (error) =>
        Effect.gen(function* () {
          if (
            !thread ||
            !parent ||
            error.status !== 200 ||
            error.reason !== "thread_not_found"
          )
            return yield* error;
          yield* ledger.forget(thread, parent.ts);
          return Option.none<SlackRef>();
        }),
      ),
      Effect.tapError(() => ledger.release(key, claim.token)),
    );
  if (Option.isNone(posted)) {
    yield* ledger.release(key, claim.token);
    return retry;
  }
  // Keep the lease on an uncertain write after Slack accepts the message.
  yield* ledger.sent(
    key,
    claim.token,
    thread
      ? {
          kind: parent ? "reply" : "root",
          thread: new Thread({
            ts: parent?.ts ?? posted.value.ts,
            attempt: notice.attempt ?? null,
            recovered: notice.recovery ?? false,
          }),
        }
      : undefined,
  );
  return accepted;
});
