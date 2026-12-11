/**
 * Loaded before every integration test file (`test/integration/bunfig.toml`).
 * It gives the run ports of its own, and makes sure a run leaves nothing new
 * in `.alchemy/`.
 *
 * Ports: the stack is served on the four `DURABLEHOOKS_DEV_*_PORT`
 * variables (ingest, the API, the web Worker and the admin Worker), and each is given a free port here unless it is set already.
 * So a run never collides with `bun run dev`, with another checkout running
 * this layer, or with an end-to-end run. They are chosen once per run: the
 * files deploy one after another on the same ports.
 *
 * Files: each file deploys the stack with `@alchemy.run/test` in dev mode
 * and destroys it at the end. That destroy removes the stage's state and
 * leaves the rest: each Worker's cache, the environment objects' SQLite,
 * the control database and its gateway's cache
 * (`test/support/StageFiles.ts` lists them). Every deploy gets new random
 * names, so every run added a dozen more directories.
 *
 * The names are only in the stage's state, which exists between a file's
 * deploy and its destroy. So before each test the names are read from it and
 * remembered, and when the run ends, what those names own is removed, if it
 * was not there when the run began. Nothing that existed before the run is
 * touched: `.alchemy/local` also holds the owner's own dev stage.
 *
 * Time: every test is held to the budget in `Budget.ts`, a second with its
 * deploys left out, and fails past it.
 *
 * Mail is the exception to finding things by name: the local mail
 * simulator writes every message to one folder, whatever the stage, with
 * nothing in a file to say which stage wrote it (`StageFiles.mails`). So
 * every mail file written while the run lasted is removed when it ends,
 * with the folders it made; mail that was there before is kept.
 */
import { afterAll, afterEach, beforeEach, expect } from "bun:test";
import { rmSync } from "node:fs";
import { defaultStage } from "@alchemy.run/test/Bun";
import { Effect } from "effect";
import * as StageFiles from "../support/StageFiles.ts";
import * as Budget from "./Budget.ts";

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

afterAll(() => {
  const now = Effect.runSync(StageFiles.listing);
  const added = Effect.runSync(StageFiles.footprint(stage, seen)).filter(
    (path) => now.has(path) && !before.has(path),
  );
  for (const path of added) {
    rmSync(path, { recursive: true, force: true });
  }
  // Deepest first, so a folder is removed after the files in it.
  const mailed = [...StageFiles.mails()]
    .filter((path) => !mailsBefore.has(path))
    .sort((a, b) => b.length - a.length);
  for (const path of mailed) {
    rmSync(path, { recursive: true, force: true });
  }
  // After the clean-up, which a failure here must not skip.
  const stale = Budget.stale();
  if (stale.length > 0) {
    throw new Error(
      `test/integration/Budget.ts excepts tests that did not run, in files that did: ${stale.map((each) => `"${each.name}" (${each.file})`).join(", ")}. Remove them.`,
    );
  }
});
