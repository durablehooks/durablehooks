/**
 * In-memory stand-ins for what `bun stage` talks to: npm, the file system,
 * and a terminal that types a script of keys and records every frame.
 */
import { stripVTControlCharacters } from "node:util";
import {
  type Cause,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Array as Arr,
  Schema,
  SemVer,
  Stdio,
  Terminal,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestConsole } from "effect/testing";
import { NpmError, NpmStage } from "../NpmStage.ts";
import { Promotion, PromotionError } from "../Promotion.ts";
import {
  DistTags,
  newestFirst,
  PackageName,
  StagedVersion,
  StageStatus,
  type StageId,
} from "../StagedVersion.ts";

export const packageName = PackageName.make("durablehooks");

/** A staged version as `npm stage list --json` prints it. */
export const npmJson = (
  version: string,
  status = "staged",
  tag = "latest",
) => ({
  id: `id-${version}`,
  packageName,
  version,
  tag,
  createdAt: "2026-11-26T14:41:51.008Z",
  actor: "GitHub Actions",
  actorType: "trusted automation",
  access: "public",
  shasum: "e406607c8ac3c7e5f5bdcfc7daf9512d7003d977",
  status,
});

/** A staged version, decoded from what npm prints, as the service does. */
export const stagedVersion = (
  version: string,
  status = "staged",
  tag = "latest",
): StagedVersion =>
  Schema.decodeUnknownSync(StagedVersion)(npmJson(version, status, tag));

export interface FakeNpmOptions {
  readonly staged: ReadonlyArray<StagedVersion>;
  /** The version `latest` points at. Approving one does not move it here. */
  readonly latest?: string;
  /** What `latest` points at from the second time it is read. */
  readonly latestLater?: string;
  /** How many `npm stage list` calls still find the review running. */
  readonly reviewLists?: number;
  /** Makes `npm stage list` fail with this reason. */
  readonly listFails?: string;
  /** Makes `npm stage approve` fail with this reason. */
  readonly approveFails?: string;
  /**
   * How many `npm stage list` calls still list a version after approving it,
   * as when npm takes a while to publish.
   */
  readonly publishLists?: number;
  /** Makes asking for a promotion fail with this reason. */
  readonly promotionFails?: string;
}

/** The dist-tags npm answers with when `latest` is this version. */
export const latestIs = (version: string) =>
  Schema.decodeUnknownSync(DistTags)({ latest: version });

/**
 * A fake `npm stage` over a list of staged versions: approving one publishes
 * it, so it leaves the list, after `publishLists` more lists. Each call lands
 * in `calls`, as the npm command it stands for.
 */
export const fakeNpm = (options: FakeNpmOptions) => {
  const calls: Array<string> = [];
  let staged = options.staged;
  let reviewLists = options.reviewLists ?? 0;
  let tagReads = 0;
  /** Approved versions, by id, and how many more lists still show them. */
  const publishing = new Map<StageId, number>();

  const promotion = Layer.succeed(
    Promotion,
    Promotion.of({
      request: (version) =>
        Effect.suspend(() => {
          calls.push(`promote ${SemVer.format(version)}`);
          return options.promotionFails === undefined
            ? Effect.void
            : Effect.fail(
                new PromotionError({
                  command: "gh workflow run",
                  reason: options.promotionFails,
                }),
              );
        }),
    }),
  );
  const stage = Layer.succeed(
    NpmStage,
    NpmStage.of({
      list: (name) =>
        Effect.suspend(() => {
          calls.push(`npm stage list ${name}`);
          if (options.listFails !== undefined) {
            return Effect.fail(
              new NpmError({
                args: ["stage", "list"],
                reason: options.listFails,
              }),
            );
          }
          for (const [id, lists] of publishing) {
            if (lists > 0) {
              publishing.set(id, lists - 1);
            } else {
              publishing.delete(id);
              staged = staged.filter((s) => s.id !== id);
            }
          }
          const reviewing = reviewLists > 0;
          reviewLists -= 1;
          return Effect.succeed(
            Arr.sort(
              staged.map((s) =>
                reviewing || !s.inReview
                  ? s
                  : new StagedVersion({
                      id: s.id,
                      packageName: s.packageName,
                      version: s.version,
                      tag: s.tag,
                      status: StageStatus.make("staged"),
                      createdAt: s.createdAt,
                      actor: s.actor,
                      shasum: s.shasum,
                    }),
              ),
              newestFirst,
            ),
          );
        }),
      // Read with every list, so not recorded in `calls`.
      tags: () =>
        Effect.sync(() => {
          const first = options.latest ?? "0.0.0";
          tagReads += 1;
          return latestIs(
            tagReads === 1 ? first : (options.latestLater ?? first),
          );
        }),
      approve: (id) =>
        Effect.suspend(() => {
          calls.push(`npm stage approve ${id}`);
          if (options.approveFails !== undefined) {
            return Effect.fail(
              new NpmError({
                args: ["stage", "approve", id],
                reason: options.approveFails,
              }),
            );
          }
          publishing.set(id, options.publishLists ?? 0);
          return Effect.void;
        }),
    }),
  );

  return { calls, layer: Layer.merge(stage, promotion) };
};

/** A key to press, by name ("down", "return", "q"), or a pause. */
export type Keystroke = string | Duration.Duration;

const keyPress = (name: string): Terminal.UserInput => ({
  input: name.length === 1 ? Option.some(name) : Option.none(),
  key: { name, ctrl: false, meta: false, shift: false },
});

/**
 * A terminal that types `keystrokes` and then ends its input, like ctrl-c.
 * One script serves every screen the session opens, the way one keyboard
 * would. `frames` holds what it displayed, without the screen controls.
 */
export const fakeTerminal = (keystrokes: ReadonlyArray<Keystroke>) => {
  const frames: Array<string> = [];
  const layer = Layer.effect(
    Terminal.Terminal,
    Effect.gen(function* () {
      const keys = yield* Queue.unbounded<Terminal.UserInput, Cause.Done>();
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          for (const keystroke of keystrokes) {
            if (Duration.isDuration(keystroke)) {
              yield* Effect.sleep(keystroke);
            } else {
              yield* Queue.offer(keys, keyPress(keystroke));
            }
          }
          yield* Queue.end(keys);
        }),
      );
      return Terminal.make({
        columns: Effect.succeed(100),
        rows: Effect.succeed(30),
        size: Effect.die("size is not used"),
        readInput: Effect.succeed(keys),
        readLine: Effect.die("readLine is not used"),
        display: (text) =>
          Effect.sync(() => {
            const plain = stripVTControlCharacters(text).replaceAll(
              "\r\n",
              "\n",
            );
            if (plain !== "") frames.push(plain);
          }),
      });
    }),
  );
  return { frames, layer };
};

/** Everything else `Command.runWith` needs. */
export const cliEnvironment = Layer.mergeAll(
  FileSystem.layerNoop({
    readFileString: (path) =>
      Effect.succeed(
        JSON.stringify({
          name:
            path === "apps/cli/package.json"
              ? packageName
              : "durablehooks-monorepo",
        }),
      ),
  }),
  Path.layer,
  Stdio.layerTest({}),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("spawning is not used")),
  ),
  TestConsole.layer,
);
