/**
 * What an integration test may take: three seconds, from its first line to
 * its last, leaving out deploying the stack (a file's `beforeAll`, and
 * `Stack.redeploy` inside a test). A test here proves wiring by waiting for
 * events, and an event on a local stack comes within a moment: the slowest
 * take under a second on a quiet machine. `tests/no-waiting` refuses a
 * sleep where it is written; this catches a wait the lint cannot see (a
 * setting left at its real value, a retry's real wait, a slow poll), which
 * costs whole seconds. The headroom is for a busy machine: a budget a
 * loaded runner can break by itself would be one more flake. `preload.ts`
 * checks every test against it and fails the one that runs over, naming it.
 *
 * The exceptions are listed here by file and name, each with why nothing
 * can make it faster. One whose file ran without it is reported at the end
 * of the run, so the list shrinks when a test is renamed or goes; but only
 * of a run that ran each of its files whole (`filtered`), since one
 * narrowed by name, or by `.only`, leaves an exception out on purpose.
 */
import { Effect } from "effect";
import * as RunArgs from "./RunArgs.ts";

export const budgetMillis = 3_000;

export interface Exception {
  /** The file, from the repository's root. */
  readonly file: string;
  /** The test's name, as `expect.getState().currentTestName` says it. */
  readonly name: string;
  readonly reason: string;
}

export const exceptions: ReadonlyArray<Exception> = [
  {
    file: "test/integration/relay.test.ts",
    name: "after an object is evicted: a listener's socket is open and presence is right, an Outcome is still recorded, a watcher is sent the next row, and a deleted environment's object refuses and builds no tables again",
    reason:
      "Eviction is workerd's own idle timer, about ten seconds, which nothing sets shorter (the one wait `tests/no-waiting` allows): every claim about an evicted object shares it.",
  },
  {
    file: "test/integration/secrets-key.test.ts",
    name: "the secrets key moves to another version: an operator shows both by fingerprint and re-encrypts every environment it walks, which then needs nothing set again once the old one retires; one it did not walk keeps working until then, and is no verdict after until its secrets are set anew",
    reason:
      "A rotation is one story across three deploys of the stack, each step relying on the keyring the one before left: two accounts signed up and in, eight webhooks verified and delivered, two walks. It waits on nothing but the receiver's arrivals, and takes about 800 ms alone, spread evenly over those calls, which a 2-core runner beside the other lanes stretched past 3 s; split, each part would deploy the stack again to reach its keyring.",
  },
];

let started = 0;
let outside = 0;
const checkpoints: Array<string> = [];

// Cumulative times can overlap when tenants are created concurrently.
// Only fixed labels and elapsed times belong in a failure message.
export const mark = (
  phase:
    | "signed up"
    | "workspace"
    | "environment"
    | "dispatched"
    | "posted"
    | "ledger"
    | "resumed",
): void => {
  checkpoints.push(
    `${phase} at ${Math.round(performance.now() - started - outside)} ms`,
  );
};

/** A test begins. */
export const start = (): void => {
  started = performance.now();
  outside = 0;
  checkpoints.length = 0;
};

/** Runs `effect` with its time left out of the test's (a deploy). */
export const outsideBudget = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const from = performance.now();
    return effect.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          outside += performance.now() - from;
        }),
      ),
    );
  });

const relative = (path: string): string => {
  const at = path.replaceAll("\\", "/").lastIndexOf("/test/integration/");
  return at === -1 ? path : path.slice(at + 1);
};

const ran = new Set<string>();
const named = new Set<string>();

/**
 * A test ends: why it failed the budget, or nothing. `path` is its file's,
 * as the runner gives it.
 */
export const finish = (path: string, name: string): string | undefined => {
  const file = relative(path);
  ran.add(file);
  named.add(`${file}\n${name}`);
  const spent = Math.round(performance.now() - started - outside);
  if (spent <= budgetMillis) return undefined;
  if (exceptions.some((each) => each.file === file && each.name === name)) {
    return undefined;
  }
  const detail = checkpoints.length
    ? ` Checkpoints: ${checkpoints.join(", ")}.`
    : "";
  return `"${name}" took ${spent} ms, past the ${budgetMillis} ms an integration test may take (deploys left out).${detail} Wait for the event that proves it, not for a time; a test nothing can make faster goes in the exceptions of test/integration/Budget.ts, with why.`;
};

/** The files that ran a test, from the repository's root. */
export const ranFiles = (): ReadonlyArray<string> => [...ran];

/** A test, or a group, marked to run alone. */
const only = /\b(?:it|test|describe)(?:\.\w+)*\.only\s*\(/;

/**
 * Whether a run left some of its files' tests out on purpose: a name
 * filter `run.ts` passed on (it sets `DURABLEHOOKS_TEST_FILTERED`), one
 * given to `bun test` by hand (`argv`), or `.only` in the source of a file
 * that ran.
 */
export const filtered = (run: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly argv: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
}): boolean =>
  run.env["DURABLEHOOKS_TEST_FILTERED"] === "1" ||
  RunArgs.filtersNames(run.argv) ||
  run.sources.some((source) => only.test(source));

/**
 * Exceptions whose file ran and whose test did not: to remove. Asked only
 * of a run that was not `filtered`.
 */
export const stale = (): ReadonlyArray<Exception> =>
  exceptions.filter(
    (each) => ran.has(each.file) && !named.has(`${each.file}\n${each.name}`),
  );
