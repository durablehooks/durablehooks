/**
 * Loaded before every integration test file (`test/integration/bunfig.toml`),
 * so a run leaves nothing new in `.alchemy/`.
 *
 * Each file deploys the stack with `@alchemy.run/test` in dev mode and
 * destroys it at the end. That destroy removes the stage's state and leaves
 * the rest: each Worker's cache, the environment objects' SQLite, the
 * control database and its gateway's cache (`test/support/StageFiles.ts`
 * lists them). Every deploy gets new random names, so every run added a
 * dozen more directories.
 *
 * The names are only in the stage's state, which exists between a file's
 * deploy and its destroy. So before each test the names are read from it and
 * remembered, and when the run ends, what those names own is removed, if it
 * was not there when the run began. Nothing that existed before the run is
 * touched: `.alchemy/local` also holds the owner's own dev stage.
 */
import { afterAll, beforeEach } from "bun:test";
import { rmSync } from "node:fs";
import { defaultStage } from "@alchemy.run/test/Bun";
import { Effect } from "effect";
import * as StageFiles from "../support/StageFiles.ts";

const stage = defaultStage();
const before = Effect.runSync(StageFiles.listing);
const seen = StageFiles.noNames();

beforeEach(() => {
  StageFiles.remember(stage, seen);
});

afterAll(() => {
  const now = Effect.runSync(StageFiles.listing);
  const added = Effect.runSync(StageFiles.footprint(stage, seen)).filter(
    (path) => now.has(path) && !before.has(path),
  );
  for (const path of added) {
    rmSync(path, { recursive: true, force: true });
  }
});
