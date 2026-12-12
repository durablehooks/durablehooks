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
 *
 * And the channels: each notice goes to the channel the operators chose
 * for its kind; with none chosen nothing is posted; a choice that cannot
 * be read fails, so the notice is tried again; and the notice that a
 * choice was made reads it as it is now.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Exit, Layer, Option, Ref } from "effect";
import { Announcer } from "../src/application/Announcer.ts";
import { ChannelChoices } from "../src/application/ChannelChoices.ts";
import { NoticeFacts } from "../src/application/NoticeFacts.ts";
import {
  type PostOptions,
  Slack,
  SlackRejected,
  SlackUnavailable,
} from "../src/application/Slack.ts";
import { Threads } from "../src/application/Threads.ts";
import { EnvironmentFacts, Facts } from "../src/domain/Facts.ts";
import { CanaryDown } from "../src/domain/Found.ts";
import {
  DeployStarted,
  DeployEnded,
  Finding,
  FirstRequest,
  type Notice,
  OperatorActed,
  Recovered,
  SignedUp,
  WorkspaceCreated,
} from "../src/domain/Notice.ts";
import { ChannelChoice, ChosenChannel } from "../src/domain/SlackChannels.ts";
import type { SlackMessage } from "../src/domain/SlackMessage.ts";
import { SlackRef } from "../src/domain/SlackRef.ts";
import { withNotes } from "../src/domain/Wording.ts";
import * as MemoryThreads from "./MemoryThreads.ts";

const at = DateTime.makeUnsafe("2026-11-30T12:04:31.250Z");

const run = {
  stage: "prod",
  runId: "42",
  runUrl: "https://github.com/durablehooks/durablehooks/actions/runs/42",
  commit: "3f9c2a1",
  subject: "Fix the pager",
  actor: "ada",
  at,
};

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

/** The channels chosen, alerts apart. */
const chosen = (growth = "C0GROWTH01", alerts: string | null = "C0ALERTS01") =>
  new ChannelChoice({
    revision: 1,
    growth: new ChosenChannel({ id: growth, name: "growth" }),
    usage: null,
    deploys: null,
    alerts:
      alerts === null
        ? null
        : new ChosenChannel({ id: alerts, name: "alerts" }),
    at,
    by: "operator@example.com",
  });

/** A call to the fake Slack. */
interface Post {
  /** The Slack channel's ID it was posted to. */
  readonly channel: string;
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
  // The choice as the database has it now, and as the notifier last kept
  // it: a test may change either, as an operator's choice would.
  const choice = yield* Ref.make<
    Effect.Effect<Option.Option<ChannelChoice>, PersistenceError>
  >(Effect.succeed(Option.some(chosen())));
  const kept = yield* Ref.make<Option.Option<Option.Option<ChannelChoice>>>(
    Option.none(),
  );
  const threads = yield* MemoryThreads.make;
  const attempted = yield* Ref.make<ReadonlyArray<string>>([]);
  const posted = yield* Ref.make<ReadonlyArray<Post>>([]);
  // Simulate a save while the notifier is waiting on a thread operation.
  const afterFind = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const afterNote = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const updated = yield* Ref.make<
    ReadonlyArray<{ ref: SlackRef; message: SlackMessage }>
  >([]);
  const facts = yield* Ref.make<Effect.Effect<Facts, PersistenceError>>(
    options.facts ?? Effect.succeed(Facts.none),
  );

  const readNow = Effect.flatten(Ref.get(choice));
  const choices = ChannelChoices.of({
    read: Effect.flatMap(Ref.get(kept), (cached) =>
      Option.match(cached, {
        onNone: () => readNow,
        onSome: Effect.succeed,
      }),
    ),
    readNow,
    choose: () => Effect.succeed(true),
  });
  const slack = Slack.of({
    post: (channel, message, postOptions) =>
      Effect.gen(function* () {
        yield* Ref.update(attempted, (all) => [...all, channel]);
        const answer = yield* options.post ??
          Effect.map(Ref.get(posted), (all) =>
            Option.some(
              new SlackRef({
                channel: postOptions?.thread?.channel ?? channel,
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
    Layer.provide(
      Layer.succeed(
        Threads,
        Threads.of({
          ...threads.service,
          find: (key) =>
            threads.service
              .find(key)
              .pipe(Effect.tap(() => Effect.flatten(Ref.get(afterFind)))),
          note: (ref, line) =>
            threads.service
              .note(ref, line)
              .pipe(Effect.tap(() => Effect.flatten(Ref.get(afterNote)))),
        }),
      ),
    ),
    Layer.provide(Layer.succeed(ChannelChoices, choices)),
  );
  const announcer = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* Announcer;
    }),
    layer,
  );
  const announce = (each: Notice) => Effect.exit(announcer.announce(each));
  return {
    announce,
    attempted,
    afterFind,
    afterNote,
    posted,
    updated,
    threads,
    facts,
    choice,
    kept,
  };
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
          "C0GROWTH01",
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

  it.effect(
    "posts nothing, keeps nothing and succeeds while no channels are chosen",
    () =>
      Effect.gen(function* () {
        const { announce, posted, threads, choice } = yield* setup();
        yield* Ref.set(choice, Effect.succeed(Option.none()));

        expect(yield* announce(signedUp)).toEqual(Exit.void);
        expect(yield* Ref.get(posted)).toEqual([]);
        expect((yield* Ref.get(threads.rows)).size).toBe(0);
      }),
  );

  it.effect(
    "without a deploy channel, both ends are acknowledged quietly and sign-ups still post",
    () =>
      Effect.gen(function* () {
        const { announce, posted, updated } = yield* setup();
        expect(yield* announce(new DeployStarted(run))).toEqual(Exit.void);
        expect(
          yield* announce(
            new DeployEnded({ ...run, outcome: "failed", hint: null }),
          ),
        ).toEqual(Exit.void);
        yield* announce(signedUp);
        expect((yield* Ref.get(posted)).map((post) => post.channel)).toEqual([
          "C0GROWTH01",
        ]);
        expect(yield* Ref.get(updated)).toEqual([]);
      }),
  );

  for (const deploys of [
    null,
    new ChosenChannel({ id: "C0DEPLOY01", name: "dplo" }),
  ]) {
    it.effect(
      `never edits a former channel when deploys move to ${deploys?.name ?? "off"}`,
      () =>
        Effect.gen(function* () {
          const { announce, posted, updated, threads, choice, kept } =
            yield* setup();
          const old = new ChannelChoice({
            ...chosen(),
            deploys: chosen().growth,
          });
          yield* Ref.set(choice, Effect.succeed(Option.some(old)));
          yield* Ref.set(kept, Option.some(Option.some(old)));
          yield* announce(new DeployStarted(run));
          expect((yield* Ref.get(threads.rows)).has("deploy:42")).toBe(true);
          yield* Ref.set(
            choice,
            Effect.succeed(
              Option.some(new ChannelChoice({ ...chosen(), deploys })),
            ),
          );
          expect(
            yield* announce(
              new DeployEnded({ ...run, outcome: "failed", hint: null }),
            ),
          ).toEqual(Exit.void);
          const posts = yield* Ref.get(posted);
          expect(posts.map((post) => post.channel)).toEqual(
            deploys === null ? [old.growth.id] : [old.growth.id, deploys.id],
          );
          expect(posts[1]?.options?.thread).toBeUndefined();
          expect(yield* Ref.get(updated)).toEqual([]);
          expect(posts[0]?.message.text).toContain(
            "Deployment to prod started",
          );
          expect(JSON.stringify(posts[0]?.message.blocks)).toContain(
            run.runUrl + "|Check deployment status",
          );
          if (deploys !== null) {
            expect(posts[1]?.message.text).toContain("failed to deploy");
            expect((yield* Ref.get(threads.rows)).size).toBe(0);
          }
        }),
    );
  }

  const crossing = Effect.fnUntraced(function* (
    options: Parameters<typeof setup>[0] = {},
  ) {
    const state = yield* setup(options);
    const old = new ChannelChoice({ ...chosen(), deploys: chosen().growth });
    yield* Ref.set(state.choice, Effect.succeed(Option.some(old)));
    yield* state.announce(new DeployStarted(run));
    const next = new ChannelChoice({
      ...chosen(),
      deploys: new ChosenChannel({ id: "C0DEPLOY01", name: "dplo" }),
    });
    yield* Ref.set(state.choice, Effect.succeed(Option.some(next)));
    return {
      ...state,
      end: new DeployEnded({ ...run, outcome: "failed", hint: null }),
    };
  });

  it.effect(
    "an unreadable start still delivers a standalone result without deleting an unknown thread",
    () =>
      Effect.gen(function* () {
        const { threads, announce, end, posted, updated } = yield* crossing();
        yield* Ref.set(threads.failing, new Set(["find"] as const));
        expect(yield* announce(end)).toEqual(Exit.void);
        const posts = yield* Ref.get(posted);
        expect(posts.map((p) => p.channel)).toEqual([
          "C0GROWTH01",
          "C0DEPLOY01",
        ]);
        expect(posts[1]?.options?.thread).toBeUndefined();
        expect(yield* Ref.get(updated)).toHaveLength(0);
        expect((yield* Ref.get(threads.rows)).has("deploy:42")).toBe(true);
      }),
  );

  const duringRun = Effect.fnUntraced(function* () {
    const state = yield* setup();
    const save = (deploys: ChosenChannel | null) =>
      Ref.set(
        state.choice,
        Effect.succeed(
          Option.some(new ChannelChoice({ ...chosen(), deploys })),
        ),
      );
    yield* save(chosen().growth);
    yield* state.announce(new DeployStarted(run));
    return {
      ...state,
      save,
      end: new DeployEnded({ ...run, outcome: "failed", hint: null }),
    };
  });
  const moved = new ChosenChannel({ id: "C0DEPLOY01", name: "dplo" });
  for (const next of [moved, null]) {
    it.effect(
      `a save during lookup redirects the outcome to ${next?.name ?? "off"} before Slack is called`,
      () =>
        Effect.gen(function* () {
          const { announce, end, attempted, posted, updated, afterFind, save } =
            yield* duringRun();
          yield* Ref.set(afterFind, save(next));
          expect(yield* announce(end)).toEqual(Exit.void);
          expect(yield* Ref.get(attempted)).toEqual(
            next === null ? ["C0GROWTH01"] : ["C0GROWTH01", next.id],
          );
          expect((yield* Ref.get(posted))[1]?.options?.thread).toBeUndefined();
          expect(yield* Ref.get(updated)).toEqual([]);
        }),
    );
    it.effect(
      `a save to ${next?.name ?? "off"} during note storage skips the edit without reposting`,
      () =>
        Effect.gen(function* () {
          const {
            announce,
            end,
            attempted,
            updated,
            afterNote,
            save,
            threads,
          } = yield* duringRun();
          yield* Ref.set(afterNote, save(next));
          expect(yield* announce(end)).toEqual(Exit.void);
          expect(yield* Ref.get(attempted)).toEqual([
            "C0GROWTH01",
            "C0GROWTH01",
          ]);
          expect(yield* Ref.get(updated)).toEqual([]);
          expect((yield* Ref.get(threads.rows)).size).toBe(0);
        }),
    );
  }
  for (const step of ["lookup", "note"]) {
    it.effect(
      `an unreadable deploy route after ${step} prevents the next write and only retries an unposted outcome`,
      () =>
        Effect.gen(function* () {
          const {
            announce,
            end,
            attempted,
            updated,
            afterFind,
            afterNote,
            choice,
          } = yield* duringRun();
          yield* Ref.set(
            step === "lookup" ? afterFind : afterNote,
            Ref.set(
              choice,
              Effect.fail(
                new PersistenceError({
                  operation: "ChannelChoices.read",
                  cause: "down",
                }),
              ),
            ),
          );
          expect(Exit.isFailure(yield* announce(end))).toBe(step === "lookup");
          expect(yield* Ref.get(attempted)).toHaveLength(
            step === "lookup" ? 1 : 2,
          );
          expect(yield* Ref.get(updated)).toEqual([]);
        }),
    );
  }

  it.effect(
    "a permanently refused result keeps the original association and sends nothing there",
    () =>
      Effect.gen(function* () {
        const original = new SlackRef({
          channel: "C0GROWTH01",
          ts: "1764504271.000001",
        });
        const first = yield* Ref.make(true);
        const { threads, announce, end, posted, updated, attempted } =
          yield* crossing({
            post: Effect.flatMap(Ref.getAndSet(first, false), (start) =>
              start
                ? Effect.succeed(Option.some(original))
                : Effect.fail(
                    new SlackRejected({
                      status: 200,
                      reason: "not_in_channel",
                    }),
                  ),
            ),
          });
        expect(yield* announce(end)).toEqual(Exit.void);
        expect(yield* Ref.get(posted)).toHaveLength(1);
        expect(yield* Ref.get(updated)).toHaveLength(0);
        expect(yield* Ref.get(attempted)).toEqual([
          original.channel,
          "C0DEPLOY01",
        ]);
        expect(
          Option.getOrThrow(yield* threads.service.find("deploy:42")).ref,
        ).toEqual(original);
        expect([...(yield* Ref.get(threads.rows)).keys()]).toEqual([
          "deploy:42",
        ]);
      }),
  );

  it.effect(
    "a moved result cannot enqueue work or overwrite a later status when the old route returns",
    () =>
      Effect.gen(function* () {
        const { announce, end, threads, choice, posted, updated } =
          yield* crossing();
        yield* Ref.set(threads.failing, new Set(["open", "forget"] as const));
        expect(yield* announce(end)).toEqual(Exit.void);
        expect(yield* Ref.get(updated)).toEqual([]);
        expect([...(yield* Ref.get(threads.rows)).keys()]).toEqual([
          "deploy:42",
        ]);
        yield* Ref.set(threads.failing, new Set());
        yield* Ref.set(
          choice,
          Effect.succeed(
            Option.some(
              new ChannelChoice({ ...chosen(), deploys: chosen().growth }),
            ),
          ),
        );
        expect(yield* announce(end)).toEqual(Exit.void);
        const posts = yield* Ref.get(posted);
        expect(posts.map((post) => post.channel)).toEqual([
          "C0GROWTH01",
          "C0DEPLOY01",
          "C0GROWTH01",
        ]);
        expect(posts[2]?.options?.thread).toEqual(posts[0]?.ref);
        const edits = yield* Ref.get(updated);
        expect(edits).toHaveLength(1);
        expect(JSON.stringify(edits[0]?.message.blocks)).toContain(
          "Failed to deploy",
        );
        expect((yield* Ref.get(threads.rows)).size).toBe(0);
      }),
  );

  it.effect("fails when the choice cannot be read, so it is tried again", () =>
    Effect.gen(function* () {
      const unreadable = new PersistenceError({
        operation: "ChannelChoices.read",
        cause: "the database is down",
      });
      const { announce, posted, choice } = yield* setup();
      yield* Ref.set(choice, Effect.fail(unreadable));

      const exit = yield* announce(signedUp);
      expect(Exit.findErrorOption(exit)).toEqual(Option.some(unreadable));
      expect(yield* Ref.get(posted)).toEqual([]);
    }),
  );

  it.effect(
    "alerts go to the growth channel when they have none of their own",
    () =>
      Effect.gen(function* () {
        const { announce, posted, choice } = yield* setup();
        yield* Ref.set(
          choice,
          Effect.succeed(Option.some(chosen("C0GROWTH01", null))),
        );

        yield* announce(canaryDown(null));
        expect((yield* Ref.get(posted)).map((post) => post.channel)).toEqual([
          "C0GROWTH01",
        ]);
      }),
  );

  it.effect(
    "the notice that channels were chosen goes where the choice says now, not where it was kept",
    () =>
      Effect.gen(function* () {
        const { announce, posted, choice, kept } = yield* setup();
        // Kept from before anyone chose; chosen since.
        yield* Ref.set(kept, Option.some(Option.none()));
        yield* Ref.set(
          choice,
          Effect.succeed(Option.some(chosen("C0GROWTH02"))),
        );
        const choosing = new OperatorActed({
          entryId: "opa_1",
          operatorEmail: "operator@example.com",
          action: "slack.channels",
          target: { kind: "slack", id: "channels", label: "#growth" },
          reason: "set up",
          outcome: "succeeded",
          recorded: true,
          at,
        });

        expect(yield* announce(signedUp)).toEqual(Exit.void);
        expect(yield* announce(choosing)).toEqual(Exit.void);
        expect(
          (yield* Ref.get(posted)).map((post) => [
            post.channel,
            post.message.text,
          ]),
        ).toEqual([
          [
            "C0GROWTH02",
            "Operator action succeeded: Choose the Slack channels, by operator@example.com",
          ],
        ]);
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
        expect(workspace?.channel).toBe("C0GROWTH01");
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
        const { announce, posted, updated, threads, choice } = yield* setup();
        expect(yield* announce(signedUp)).toEqual(Exit.void);
        yield* Ref.set(
          choice,
          Effect.succeed(Option.some(chosen("C0GROWTH02"))),
        );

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
        expect(first.channel).toBe("C0ALERTS01");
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
