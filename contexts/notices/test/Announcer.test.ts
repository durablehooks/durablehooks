/**
 * The notifier's use case: a notice is worded with what was looked up and
 * posted to its channel; a lookup that fails still posts; Slack refusing a
 * notice for good is the end of it; Slack not taking it now fails, so the
 * queue tries again.
 *
 * And threads: a sign-up starts one, its workspace and the workspace's
 * milestones reply in it and are listed on its first message; a finding
 * starts one, says itself again there, broadcast, and its end closes it.
 * Everything after the post is passed over when it fails: the notice was
 * posted, and is not posted again.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Exit, Layer, Option, Ref } from "effect";
import { Announcer } from "../src/application/Announcer.ts";
import { NoticeFacts } from "../src/application/NoticeFacts.ts";
import {
  type PostOptions,
  Slack,
  SlackRejected,
  SlackUnavailable,
} from "../src/application/Slack.ts";
import type { Channel } from "../src/domain/Channel.ts";
import { EnvironmentFacts, Facts } from "../src/domain/Facts.ts";
import { CanaryDown } from "../src/domain/Found.ts";
import {
  Finding,
  FirstRequest,
  type Notice,
  Recovered,
  SignedUp,
  WorkspaceCreated,
} from "../src/domain/Notice.ts";
import type { SlackMessage } from "../src/domain/SlackMessage.ts";
import { SlackRef } from "../src/domain/SlackRef.ts";
import { withNotes } from "../src/domain/Wording.ts";
import * as MemoryThreads from "./MemoryThreads.ts";

const at = DateTime.makeUnsafe("2026-11-30T12:04:31.250Z");

const signedUp = new SignedUp({
  userId: "usr_1",
  email: "ada@example.com",
  name: "Ada Lovelace",
  admission: "listed",
  at,
});

const notice = new WorkspaceCreated({
  workspaceId: "org_1",
  name: "Analytical Engines",
  slug: "ws-1",
  creatorId: "usr_1",
  creatorEmail: "ada@example.com",
  at,
});

const environmentId = EnvironmentId.make("env_01JDK6Z4Y7E3Q5W8R2T9N1M0PA");

const firstRequest = new FirstRequest({
  environmentId,
  source: "stripe",
  at,
});

const production = new Facts({
  environment: new EnvironmentFacts({
    name: "production",
    slug: "k3v8q2p4m7x9",
    workspaceId: "org_1",
    workspaceName: "Analytical Engines",
    local: false,
    createdAt: at,
  }),
});

const canaryDown = (since: DateTime.Utc | null) =>
  new Finding({
    found: new CanaryDown({
      state: "silent",
      lastCheckedAt: at,
      message: null,
    }),
    since,
    at,
  });

const canaryBack = new Recovered({
  check: "canary",
  key: "canary",
  since: at,
  at: DateTime.add(at, { minutes: 50 }),
});

/** A call to the fake Slack. */
interface Post {
  readonly channel: Channel;
  readonly message: SlackMessage;
  readonly options: PostOptions | undefined;
  /** Where it was posted, as the fake answered. */
  readonly ref: SlackRef;
}

/**
 * The announcer with a fake Slack, these lookups and threads in memory,
 * and what was posted and edited.
 */
const setup = Effect.fnUntraced(function* (
  options: {
    readonly post?: Effect.Effect<
      Option.Option<SlackRef>,
      SlackUnavailable | SlackRejected
    >;
    readonly update?: Effect.Effect<void, SlackUnavailable | SlackRejected>;
    readonly facts?: Effect.Effect<Facts, PersistenceError>;
  } = {},
) {
  const threads = yield* MemoryThreads.make;
  const posted = yield* Ref.make<ReadonlyArray<Post>>([]);
  const updated = yield* Ref.make<
    ReadonlyArray<{ ref: SlackRef; message: SlackMessage }>
  >([]);
  const facts = yield* Ref.make<Effect.Effect<Facts, PersistenceError>>(
    options.facts ?? Effect.succeed(Facts.none),
  );

  // The channel IDs the settings name; a test may change one, as a new
  // setting would.
  const where: Record<Channel, string> = {
    growth: "C0GROWTH01",
    alerts: "C0ALERTS01",
  };
  const slack = Slack.of({
    post: (channel, message, postOptions) =>
      Effect.gen(function* () {
        const answer = yield* options.post ??
          Effect.map(Ref.get(posted), (all) =>
            Option.some(
              new SlackRef({
                channel: postOptions?.thread?.channel ?? where[channel],
                ts: `1764504271.${String(all.length + 1).padStart(6, "0")}`,
              }),
            ),
          );
        if (Option.isSome(answer)) {
          yield* Ref.update(posted, (all) => [
            ...all,
            { channel, message, options: postOptions, ref: answer.value },
          ]);
        }
        return answer;
      }),
    channelId: (channel) => Option.some(where[channel]),
    update: (ref, message) =>
      Ref.update(updated, (all) => [...all, { ref, message }]).pipe(
        Effect.andThen(options.update ?? Effect.void),
      ),
  });

  const layer = Announcer.layer.pipe(
    Layer.provide(Layer.succeed(Slack, slack)),
    Layer.provide(
      Layer.succeed(
        NoticeFacts,
        NoticeFacts.of({
          factsFor: () => Effect.flatten(Ref.get(facts)),
        }),
      ),
    ),
    Layer.provide(threads.layer),
  );
  const announcer = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* Announcer;
    }),
    layer,
  );
  const announce = (each: Notice) => Effect.exit(announcer.announce(each));
  return { announce, posted, updated, threads, facts, where };
});

const keysOf = (rows: ReadonlyMap<string, MemoryThreads.Row>) =>
  [...rows.keys()].sort();

describe("Announcer.announce", () => {
  it.effect("words the notice with what was looked up, on its channel", () =>
    Effect.gen(function* () {
      const { announce, posted } = yield* setup({
        facts: Effect.succeed(new Facts({ firstWorkspace: true })),
      });

      expect(yield* announce(notice)).toEqual(Exit.void);
      expect(
        (yield* Ref.get(posted)).map((post) => [
          post.channel,
          post.message.text,
        ]),
      ).toEqual([
        [
          "growth",
          "New workspace: Analytical Engines, made by ada@example.com, their first",
        ],
      ]);
    }),
  );

  it.effect(
    "succeeds the same when the deployment has no Slack, and keeps no thread",
    () =>
      Effect.gen(function* () {
        const { announce, threads } = yield* setup({
          post: Effect.succeed(Option.none()),
        });

        expect(yield* announce(signedUp)).toEqual(Exit.void);
        expect((yield* Ref.get(threads.rows)).size).toBe(0);
      }),
  );

  it.effect("posts without what could not be looked up", () =>
    Effect.gen(function* () {
      const { announce, posted } = yield* setup({
        facts: Effect.fail(
          new PersistenceError({
            operation: "WorkspaceRepository.listFor",
            cause: "the database is down",
          }),
        ),
      });

      expect(yield* announce(notice)).toEqual(Exit.void);
      expect((yield* Ref.get(posted)).map((post) => post.message.text)).toEqual(
        ["New workspace: Analytical Engines, made by ada@example.com"],
      );
    }),
  );

  it.effect("drops a notice Slack refused for good, and keeps nothing", () =>
    Effect.gen(function* () {
      const { announce, threads } = yield* setup({
        post: Effect.fail(
          new SlackRejected({ status: 200, reason: "not_in_channel" }),
        ),
      });

      expect(yield* announce(signedUp)).toEqual(Exit.void);
      expect((yield* Ref.get(threads.rows)).size).toBe(0);
    }),
  );

  it.effect("fails when Slack cannot take it now, so it is tried again", () =>
    Effect.gen(function* () {
      const unavailable = new SlackUnavailable({
        status: 429,
        retryAfterSeconds: 30,
        reason: "rate limited",
      });
      const { announce, threads } = yield* setup({
        post: Effect.fail(unavailable),
      });
      const exit = yield* announce(signedUp);

      expect(Exit.isFailure(exit)).toBe(true);
      expect(Exit.findErrorOption(exit)).toEqual(Option.some(unavailable));
      expect((yield* Ref.get(threads.rows)).size).toBe(0);
    }),
  );
});

describe("a person's thread", () => {
  it.effect(
    "a sign-up starts it; their workspace and its first webhook reply in it, each listed on the first message",
    () =>
      Effect.gen(function* () {
        const { announce, posted, updated, threads, facts } = yield* setup();

        expect(yield* announce(signedUp)).toEqual(Exit.void);
        const [first] = yield* Ref.get(posted);
        if (first === undefined) return yield* Effect.die("nothing posted");
        expect(first.options).toEqual({});
        expect(keysOf(yield* Ref.get(threads.rows))).toEqual(["person:usr_1"]);

        expect(yield* announce(notice)).toEqual(Exit.void);
        const workspace = (yield* Ref.get(posted))[1];
        expect(workspace?.channel).toBe("growth");
        expect(workspace?.options).toEqual({
          thread: first.ref,
          broadcast: false,
        });
        // Its key is kept on the sign-up's message, which now lists it.
        const rows = yield* Ref.get(threads.rows);
        expect(keysOf(rows)).toEqual(["person:usr_1", "workspace:org_1"]);
        expect(rows.get("workspace:org_1")?.ref).toEqual(first.ref);
        expect(rows.get("workspace:org_1")?.notes).toEqual([
          "Made workspace Analytical Engines",
        ]);
        expect(yield* Ref.get(updated)).toEqual([
          {
            ref: first.ref,
            message: withNotes(first.message, [
              "Made workspace Analytical Engines",
            ]),
          },
        ]);

        yield* Ref.set(facts, Effect.succeed(production));
        expect(yield* announce(firstRequest)).toEqual(Exit.void);
        const milestone = (yield* Ref.get(posted))[2];
        expect(milestone?.message.text).toContain(
          "First webhook into production",
        );
        expect(milestone?.options).toEqual({
          thread: first.ref,
          broadcast: false,
        });
        const notes = [
          "Made workspace Analytical Engines",
          "First webhook into production in Analytical Engines",
        ];
        expect((yield* Ref.get(updated)).at(-1)).toEqual({
          ref: first.ref,
          message: withNotes(first.message, notes),
        });
        // Every key of the message carries the same notes.
        for (const row of (yield* Ref.get(threads.rows)).values()) {
          expect(row.notes).toEqual(notes);
        }
      }),
  );

  it.effect(
    "a workspace whose creator's thread is not known starts its own, and its milestones reply there",
    () =>
      Effect.gen(function* () {
        const { announce, posted, updated, facts } = yield* setup();

        expect(yield* announce(notice)).toEqual(Exit.void);
        const [own] = yield* Ref.get(posted);
        if (own === undefined) return yield* Effect.die("nothing posted");
        expect(own.options).toEqual({});

        yield* Ref.set(facts, Effect.succeed(production));
        yield* announce(firstRequest);
        expect((yield* Ref.get(posted))[1]?.options?.thread).toEqual(own.ref);
        expect((yield* Ref.get(updated)).map((each) => each.ref)).toEqual([
          own.ref,
        ]);
      }),
  );

  it.effect(
    "a milestone of an environment the directory does not have is a message of its own",
    () =>
      Effect.gen(function* () {
        const { announce, posted, updated } = yield* setup();
        yield* announce(signedUp);
        yield* announce(notice);
        yield* announce(firstRequest);
        expect((yield* Ref.get(posted))[2]?.options).toEqual({});
        expect(yield* Ref.get(updated)).toHaveLength(1);
      }),
  );
  it.effect(
    "a thread kept in a channel the settings no longer name is not replied in: the notice starts its own",
    () =>
      Effect.gen(function* () {
        const { announce, posted, updated, threads, where } = yield* setup();
        expect(yield* announce(signedUp)).toEqual(Exit.void);
        where.growth = "C0GROWTH02";

        expect(yield* announce(notice)).toEqual(Exit.void);
        const workspace = (yield* Ref.get(posted))[1];
        expect(workspace?.options).toEqual({});
        expect(workspace?.ref.channel).toBe("C0GROWTH02");
        expect(yield* Ref.get(updated)).toEqual([]);
        // Its key is kept on its own message, in the channel named now.
        expect(
          (yield* Ref.get(threads.rows)).get("workspace:org_1")?.ref,
        ).toEqual(workspace?.ref);
      }),
  );
});

describe("a finding's thread", () => {
  it.effect(
    "a finding starts it; said again, it replies there, broadcast; its end replies, broadcast, says so on the first message and closes it",
    () =>
      Effect.gen(function* () {
        const { announce, posted, updated, threads } = yield* setup();

        yield* announce(canaryDown(null));
        const [first] = yield* Ref.get(posted);
        if (first === undefined) return yield* Effect.die("nothing posted");
        expect(first.channel).toBe("alerts");
        expect(first.options).toEqual({});

        yield* announce(canaryDown(at));
        expect((yield* Ref.get(posted))[1]?.options).toEqual({
          thread: first.ref,
          broadcast: true,
        });
        expect(yield* Ref.get(updated)).toEqual([]);

        yield* announce(canaryBack);
        const back = (yield* Ref.get(posted))[2];
        expect(back?.message.text).toContain("The canary is reporting again");
        expect(back?.options).toEqual({ thread: first.ref, broadcast: true });
        expect(yield* Ref.get(updated)).toEqual([
          {
            ref: first.ref,
            message: withNotes(first.message, [
              "Over at 2026-11-30 12:54 UTC, after 50 minutes",
            ]),
          },
        ]);
        expect((yield* Ref.get(threads.rows)).size).toBe(0);

        // New again, it starts a thread of its own.
        yield* announce(canaryDown(null));
        expect((yield* Ref.get(posted))[3]?.options).toEqual({});
      }),
  );

  it.effect("a finding new again moves its key to the message it starts", () =>
    Effect.gen(function* () {
      const { announce, posted, threads } = yield* setup();
      yield* announce(canaryDown(null));
      // Its cool-down forgotten, but not its thread: new again.
      yield* announce(canaryDown(null));
      const second = (yield* Ref.get(posted))[1];
      expect((yield* Ref.get(threads.rows)).get("finding:canary")?.ref).toEqual(
        second?.ref,
      );
    }),
  );
});

describe("after the post", () => {
  it.effect(
    "a thread that cannot be looked up is posted as a message of its own",
    () =>
      Effect.gen(function* () {
        const { announce, posted, threads } = yield* setup();
        yield* announce(signedUp);
        yield* Ref.set(threads.failing, new Set(["find"] as const));
        expect(yield* announce(notice)).toEqual(Exit.void);
        expect((yield* Ref.get(posted))[1]?.options).toEqual({});
      }),
  );

  it.effect("a thread that cannot be kept is passed over", () =>
    Effect.gen(function* () {
      const { announce, posted, threads } = yield* setup();
      yield* Ref.set(threads.failing, new Set(["open"] as const));
      expect(yield* announce(signedUp)).toEqual(Exit.void);
      expect(yield* Ref.get(posted)).toHaveLength(1);
      expect((yield* Ref.get(threads.rows)).size).toBe(0);
    }),
  );

  it.effect(
    "a note that cannot be kept is passed over, and the first message is edited with it all the same",
    () =>
      Effect.gen(function* () {
        const { announce, posted, updated, threads } = yield* setup();
        yield* announce(signedUp);
        yield* Ref.set(threads.failing, new Set(["note"] as const));
        expect(yield* announce(notice)).toEqual(Exit.void);
        const [first] = yield* Ref.get(posted);
        if (first === undefined) return yield* Effect.die("nothing posted");
        expect(yield* Ref.get(updated)).toEqual([
          {
            ref: first.ref,
            message: withNotes(first.message, [
              "Made workspace Analytical Engines",
            ]),
          },
        ]);
      }),
  );

  it.effect(
    "an edit Slack does not take is passed over, and the thread still closes",
    () =>
      Effect.gen(function* () {
        const { announce, threads } = yield* setup({
          update: Effect.fail(
            new SlackUnavailable({
              status: 503,
              retryAfterSeconds: null,
              reason: "down",
            }),
          ),
        });
        yield* announce(canaryDown(null));
        expect(yield* announce(canaryBack)).toEqual(Exit.void);
        expect((yield* Ref.get(threads.rows)).size).toBe(0);
      }),
  );

  it.effect("an edit Slack refuses is passed over", () =>
    Effect.gen(function* () {
      const { announce } = yield* setup({
        update: Effect.fail(
          new SlackRejected({ status: 200, reason: "cant_update_message" }),
        ),
      });
      yield* announce(signedUp);
      expect(yield* announce(notice)).toEqual(Exit.void);
    }),
  );

  it.effect("a thread that cannot be forgotten is passed over", () =>
    Effect.gen(function* () {
      const { announce, posted, threads } = yield* setup();
      yield* announce(canaryDown(null));
      yield* Ref.set(threads.failing, new Set(["forget"] as const));
      expect(yield* announce(canaryBack)).toEqual(Exit.void);
      expect(yield* Ref.get(posted)).toHaveLength(2);
    }),
  );
});
