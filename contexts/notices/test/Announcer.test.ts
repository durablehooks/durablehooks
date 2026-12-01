/**
 * The notifier's use case: a notice is worded with what was looked up and
 * posted to its channel; a lookup that fails still posts; Slack refusing a
 * notice for good is the end of it; Slack not taking it now fails, so the
 * queue tries again.
 */
import { describe, expect } from "bun:test";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Exit, Layer, Option } from "effect";
import { Announcer } from "../src/application/Announcer.ts";
import { NoticeFacts } from "../src/application/NoticeFacts.ts";
import {
  Slack,
  SlackRejected,
  SlackUnavailable,
} from "../src/application/Slack.ts";
import type { Channel } from "../src/domain/Channel.ts";
import { Facts } from "../src/domain/Facts.ts";
import { WorkspaceCreated } from "../src/domain/Notice.ts";
import type { SlackMessage } from "../src/domain/SlackMessage.ts";
import { SlackRef } from "../src/domain/SlackRef.ts";

const notice = new WorkspaceCreated({
  workspaceId: "org_1",
  name: "Analytical Engines",
  slug: "ws-1",
  creatorId: "usr_1",
  creatorEmail: "ada@example.com",
  at: DateTime.makeUnsafe("2026-11-30T12:04:31.250Z"),
});

/** Where the fake Slack says it posted. */
const where = new SlackRef({ channel: "C0GROWTH01", ts: "1764504271.000100" });

/** The announcer with this Slack and these lookups, and what was posted. */
const announcer = (options: {
  readonly post?: Effect.Effect<
    Option.Option<SlackRef>,
    SlackUnavailable | SlackRejected
  >;
  readonly facts?: Effect.Effect<Facts, PersistenceError>;
}) => {
  const posted: Array<{ channel: Channel; message: SlackMessage }> = [];
  const layer = Announcer.layer.pipe(
    Layer.provide(
      Layer.succeed(
        Slack,
        Slack.of({
          post: (channel, message) =>
            Effect.sync(() => posted.push({ channel, message })).pipe(
              Effect.andThen(
                options.post ?? Effect.succeed(Option.some(where)),
              ),
            ),
          update: () => Effect.die("the announcer edits nothing yet"),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        NoticeFacts,
        NoticeFacts.of({
          factsFor: () => options.facts ?? Effect.succeed(Facts.none),
        }),
      ),
    ),
  );
  const announce = Effect.gen(function* () {
    return yield* Effect.exit((yield* Announcer).announce(notice));
  }).pipe(Effect.provide(layer));
  return { announce, posted };
};

describe("Announcer.announce", () => {
  it.effect("words the notice with what was looked up, on its channel", () =>
    Effect.gen(function* () {
      const { announce, posted } = announcer({
        facts: Effect.succeed(new Facts({ firstWorkspace: true })),
      });

      expect(yield* announce).toEqual(Exit.void);
      expect(posted.map((post) => [post.channel, post.message.text])).toEqual([
        [
          "growth",
          "New workspace: Analytical Engines, made by ada@example.com, their first",
        ],
      ]);
    }),
  );

  it.effect("succeeds the same when the deployment has no Slack", () =>
    Effect.gen(function* () {
      const { announce, posted } = announcer({
        post: Effect.succeed(Option.none()),
      });

      expect(yield* announce).toEqual(Exit.void);
      expect(posted).toHaveLength(1);
    }),
  );

  it.effect("posts without what could not be looked up", () =>
    Effect.gen(function* () {
      const { announce, posted } = announcer({
        facts: Effect.fail(
          new PersistenceError({
            operation: "WorkspaceRepository.listFor",
            cause: "the database is down",
          }),
        ),
      });

      expect(yield* announce).toEqual(Exit.void);
      expect(posted.map((post) => post.message.text)).toEqual([
        "New workspace: Analytical Engines, made by ada@example.com",
      ]);
    }),
  );

  it.effect("drops a notice Slack refused for good", () =>
    Effect.gen(function* () {
      const { announce } = announcer({
        post: Effect.fail(
          new SlackRejected({ status: 200, reason: "not_in_channel" }),
        ),
      });

      expect(yield* announce).toEqual(Exit.void);
    }),
  );

  it.effect("fails when Slack cannot take it now, so it is tried again", () =>
    Effect.gen(function* () {
      const unavailable = new SlackUnavailable({
        status: 429,
        retryAfterSeconds: 30,
        reason: "rate limited",
      });
      const { announce } = announcer({ post: Effect.fail(unavailable) });
      const exit = yield* announce;

      expect(Exit.isFailure(exit)).toBe(true);
      expect(Exit.findErrorOption(exit)).toEqual(Option.some(unavailable));
    }),
  );
});
