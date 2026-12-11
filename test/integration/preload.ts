/**
 * Loaded before the files of a lane (`test/integration/bunfig.toml`): one
 * `bun test` process runs one lane (`Lanes.ts`), and this sets it up,
 * holds each test to its budget, and removes what the lane left.
 *
 * Which lane: `DURABLEHOOKS_TEST_LANE`, as `run.ts` sets it, or, for
 * `bun test` run by hand, the lane of the files it was given, all of one
 * lane. A file in no lane, or files of two, fail the run before anything
 * is deployed.
 *
 * The lane's settings are put in this process's environment here, before
 * any file is loaded, and the stack is deployed with them when its first
 * file asks for it (`Stack.make`); nothing a file does changes them. The
 * stage is the lane's own (`test_<user>_<lane>`), and so are the ports: the
 * stack is served on the four `DURABLEHOOKS_DEV_*_PORT` variables (ingest,
 * the API, the web Worker and the admin Worker), which `run.ts` gives each
 * lane apart, and which are given free ports here when they are not set.
 * So lanes run side by side, and none collides with `bun run dev`, another
 * checkout running this layer, or an end-to-end run.
 *
 * Files: the stack is destroyed when the lane's files have run. That
 * destroy removes the stage's state and leaves the rest: each Worker's
 * cache, the environment objects' SQLite, the control database and its
 * gateway's cache (`test/support/StageFiles.ts` lists them). Every deploy
 * gets new random names, so every run added a dozen more directories.
 *
 * The names are only in the stage's state, which exists between the deploy
 * and the destroy. So before each test the names are read from it and
 * remembered, and when the lane ends, what those names own is removed, if
 * it was not there when the lane began. Nothing that existed before is
 * touched: `.alchemy/local` also holds the owner's own dev stage.
 *
 * Time: every test is held to the budget in `Budget.ts`, three seconds with
 * its deploys left out, and fails past it. An exception to it that did not
 * run fails the lane, unless the run was narrowed by name or `.only`
 * (`Budget.filtered`).
 *
 * Mail is the exception to finding things by name: the local mail
 * simulator writes every message to one folder, whatever the stage, with
 * nothing in a file to say which stage wrote it (`StageFiles.mails`). So
 * the mail written while the run lasted is removed when it ends: by
 * `run.ts` once every lane has ended, since a lane that ended first would
 * otherwise remove mail another is about to read, or here, for a lane run
 * by hand.
 */
import { afterAll, afterEach, beforeEach, expect } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { defaultStage } from "@alchemy.run/test/Bun";
import { Effect } from "effect";
import * as BundleCache from "../support/BundleCache.ts";
import * as StageFiles from "../support/StageFiles.ts";
import * as Budget from "./Budget.ts";
import * as Lanes from "./Lanes.ts";
import * as RunArgs from "./RunArgs.ts";

/** The lane of the files this process was given, or why there is none. */
const lane = ((): Lanes.LaneName => {
  // A flag's value is never a file, though it be `-t deliver.test.ts`.
  const given = RunArgs.testFiles(process.argv.slice(1));
  const outside = given.filter((file) => Lanes.laneOf(file) === undefined);
  if (outside.length > 0) {
    throw new Error(
      `${outside.join(", ")} is in no lane: add it to a lane in test/integration/Lanes.ts.`,
    );
  }
  const of = new Set(given.map((file) => Lanes.laneOf(file)));
  const named = process.env["DURABLEHOOKS_TEST_LANE"];
  if (named !== undefined) {
    if (!(named in Lanes.lanes)) {
      throw new Error(
        `There is no lane ${named} in test/integration/Lanes.ts.`,
      );
    }
    const others = given.filter((file) => Lanes.laneOf(file) !== named);
    if (others.length > 0) {
      throw new Error(`${others.join(", ")} is not in the lane ${named}.`);
    }
    return named as Lanes.LaneName;
  }
  const [only, ...more] = [...of];
  if (only === undefined || more.length > 0) {
    throw new Error(
      "Run the integration layer with `bun run test:integration`, which runs each lane in a process of its own; `bun test` by hand takes the files of one lane.",
    );
  }
  return only;
})();

process.env["DURABLEHOOKS_TEST_LANE"] = lane;
// The lane's stage, from the base every lane shares, whatever the shell
// set: an `ALCHEMY_TEST_STAGE` inherited as it is would be every lane's.
const baseStage = Lanes.baseStageOf(process.env, defaultStage());
process.env[Lanes.baseStageSetting] = baseStage;
process.env["ALCHEMY_TEST_STAGE"] = Lanes.stageOf(baseStage, lane);
for (const name of Lanes.owned) {
  delete process.env[name];
}
for (const [name, value] of Object.entries(Lanes.settingsOf(lane))) {
  process.env[name] = value;
}
// Each Worker bundled once, by whichever lane gets there first, and not
// again until its source changes (`BundleCache.ts`). Set empty to bundle
// as `alchemy dev` does.
process.env[BundleCache.setting] ??= BundleCache.directory;

const handedOut = new Set<number>();

/**
 * A port nothing listens on now, found by letting the system pick one and
 * letting it go. Another process could take it before the stack binds it,
 * but the window is short, and no port is handed out twice in a run.
 */
const freePort = (): number => {
  for (;;) {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data: () => undefined },
    });
    const { port } = listener;
    listener.stop(true);
    if (!handedOut.has(port)) {
      handedOut.add(port);
      return port;
    }
  }
};

for (const name of [
  "DURABLEHOOKS_DEV_INGEST_PORT",
  "DURABLEHOOKS_DEV_API_PORT",
  "DURABLEHOOKS_DEV_WEB_PORT",
  "DURABLEHOOKS_DEV_ADMIN_PORT",
]) {
  process.env[name] ??= String(freePort());
}

const stage = defaultStage();
const before = Effect.runSync(StageFiles.listing);
/** Set by `run.ts`, which removes the run's mail once every lane is done. */
const byRunner = process.env["DURABLEHOOKS_TEST_RUNNER"] === "1";
const mailsBefore = StageFiles.mails();
const seen = StageFiles.noNames();

beforeEach(() => {
  StageFiles.remember(stage, seen);
  Budget.start();
});

/**
 * The test running, as Jest's `expect.getState()` says it: Bun answers it,
 * and its types leave it out.
 */
const running = (
  expect as unknown as {
    readonly getState: () => {
      readonly testPath?: string;
      readonly currentTestName?: string;
    };
  }
).getState;

// Each test against its budget (`Budget.ts`): one that runs over fails.
afterEach(() => {
  const { testPath, currentTestName } = running();
  const over = Budget.finish(testPath ?? "", currentTestName ?? "");
  if (over !== undefined) {
    throw new Error(over);
  }
});

// Bun runs a preload's `afterAll` once, after the last file.
afterAll(
  async () => {
    try {
      // The lane's stack, destroyed, and its processes stopped.
      await Lanes.close();
    } finally {
      const now = Effect.runSync(StageFiles.listing);
      const added = Effect.runSync(StageFiles.footprint(stage, seen)).filter(
        (path) => now.has(path) && !before.has(path),
      );
      for (const path of added) {
        rmSync(path, { recursive: true, force: true });
      }
      if (!byRunner) {
        // Deepest first, so a folder is removed after the files in it.
        const mailed = [...StageFiles.mails()]
          .filter((path) => !mailsBefore.has(path))
          .sort((a, b) => b.length - a.length);
        for (const path of mailed) {
          rmSync(path, { recursive: true, force: true });
        }
      }
    }
    // After the clean-up, which a failure here must not skip. Only of a
    // run that ran its files whole: a filter leaves exceptions out.
    const narrowed = Budget.filtered({
      env: process.env,
      argv: process.argv,
      sources: Budget.ranFiles().map((file) =>
        readFileSync(resolve(import.meta.dir, "../..", file), "utf8"),
      ),
    });
    const stale = narrowed ? [] : Budget.stale();
    if (stale.length > 0) {
      throw new Error(
        `test/integration/Budget.ts excepts tests that did not run, in files that did: ${stale.map((each) => `"${each.name}" (${each.file})`).join(", ")}. Remove them.`,
      );
    }
  },
  { timeout: 120_000 },
);
