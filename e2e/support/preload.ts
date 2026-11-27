/**
 * Loaded before every end-to-end test file (`e2e/bunfig.toml`).
 *
 * - First, cleans up after earlier runs that were killed (`Reaper`), unless
 *   it is a worker of `bun run test:e2e`, which did that before starting it.
 * - At the end, disposes the world and the harness: every stack is stopped
 *   and its files removed.
 * - On SIGINT or SIGTERM (Ctrl-C), does the same before exiting, so an
 *   interrupted run goes through the same release path as a finished one.
 * - On `exit`, as a last resort, SIGKILLs whatever the ledger still lists.
 *   Bun emits `exit` only when the process exits early (`process.exit`),
 *   which is when it is needed.
 */
import { afterAll, beforeAll } from "bun:test";
import { killListedSync } from "./Ledger.ts";
import * as Reaper from "./Reaper.ts";
import * as World from "./World.ts";

beforeAll(async () => {
  // A worker of `bun run test:e2e`, which has reaped already.
  if (process.env["DURABLEHOOKS_E2E_WORKER"] === "1") return;
  const reaped = await World.harness.runPromise(Reaper.reap());
  if (reaped.length > 0) {
    console.error(Reaper.describe(reaped));
  }
}, 120_000);

afterAll(() => World.dispose(), 120_000);

/**
 * One Ctrl-C can arrive twice: `bun run test:e2e` passes it on to this
 * process, which the terminal has already signalled. A second signal counts
 * as "again" only once the first is a moment old.
 */
let firstSignalAt: number | undefined;
const stop = (signal: NodeJS.Signals, code: number) => {
  const now = performance.now();
  if (firstSignalAt !== undefined) {
    if (now - firstSignalAt < 1_000) {
      return;
    }
    console.error(`\n${signal} again: killing everything this run started.`);
    killListedSync();
    process.exit(code);
  }
  firstSignalAt = now;
  console.error(
    `\n${signal}: stopping every stack this run started. Press Ctrl-C again to kill them at once.`,
  );
  World.dispose().then(
    () => process.exit(code),
    (error: unknown) => {
      console.error(error);
      killListedSync();
      process.exit(code);
    },
  );
};

process.on("SIGINT", () => stop("SIGINT", 130));
process.on("SIGTERM", () => stop("SIGTERM", 143));
process.on("exit", killListedSync);
