/**
 * Long-lived instances that runs fire at: Acme, the stack with sign-in off
 * and the stack with sign-in on, started once by `bun run e2e:up` (or by a
 * run that found none) and described in `.alchemy/e2e/instances.json`.
 *
 * A run reads that file and attaches, which takes milliseconds, instead of
 * starting two stacks, which takes most of a minute. A run of the local
 * journeys alone, which never reach the stack with sign-in on, starts only
 * Acme and the stack with sign-in off (`Stacks`); its file says `hosted`
 * is `null`, and a run that needs both does not attach to it. The file is trusted
 * only while the process that wrote it is alive (by pid and start time) and
 * every address in it answers; a stale one is removed, and the reaper deals
 * with what its dead owner left, as for any dead runner.
 *
 * A checkout has at most one set of instances. Whoever starts them claims
 * the file first, before any stack is up, and only its owner removes it.
 * So `e2e:up` and a run that found nothing cannot both start a set, and
 * neither can delete the other's file; a run that finds a claim waits for
 * those instances and attaches to them.
 *
 * The hosted stack's sign-up allowlist is fixed when it starts, and runs
 * must not reuse each other's accounts. So it is started with a pool of
 * addresses, and runs take them in order through a counter kept beside the
 * file (`accounts`), under a lock, so concurrent workers and consecutive
 * runs never hand out the same one. The pool is `poolSize` addresses, each carrying the stage's name; most
 * hosted journeys share one account per worker and make environments
 * instead (`Owner.ts`), so a run takes a handful. When the pool runs out,
 * restart `e2e:up`: a new stage has a new database and a fresh pool.
 */
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  Console,
  Context,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import { Acme } from "./Acme.ts";
import * as LocalStack from "./LocalStack.ts";
import * as ProcessTable from "./ProcessTable.ts";
import * as Repository from "./Repository.ts";

export const file = join(Repository.ledger, "instances.json");
const accountsFile = join(Repository.ledger, "accounts.json");

/** How many addresses the hosted stack of a set of instances allows. */
export const poolSize = 2000;

/**
 * The `n`th address of a hosted stage's pool, which carries the stage's
 * name, so the mail to it is the stage's alone (`LocalStack.addressFor`).
 */
export const address = (stage: string, n: number) =>
  LocalStack.addressFor(stage, `person-${String(n + 1).padStart(4, "0")}`);

const StackRecord = Schema.Struct({
  stage: Schema.String,
  apiPort: Schema.Int,
  ingestPort: Schema.Int,
  webPort: Schema.Int,
  adminPort: Schema.Int,
  logFile: Schema.String,
  pid: Schema.Int,
});

export const Instances = Schema.Struct({
  /** The process that started them, and stops them when it ends. */
  runner: ProcessTable.Recorded,
  acme: Schema.Struct({ url: Schema.String }),
  open: StackRecord,
  /** `null` when only the stack with sign-in off was started. */
  hosted: Schema.NullOr(StackRecord),
  poolSize: Schema.Int,
  startedInMillis: Schema.Int,
});
export type Instances = typeof Instances.Type;

/**
 * What the file holds while its instances are still starting: who is
 * starting them, so nobody else starts a second set.
 */
const Claim = Schema.Struct({
  runner: ProcessTable.Recorded,
  starting: Schema.Literal(true),
});
type Claim = typeof Claim.Type;

const WrittenJson = Schema.fromJsonString(Schema.Union([Instances, Claim]));

/** Whether what the file holds is a set of instances that has started. */
export const isUp = (written: Instances | Claim): written is Instances =>
  "acme" in written;

/** Someone else has the instances, or is starting them. */
export class AlreadyClaimed extends Schema.TaggedError<AlreadyClaimed>()(
  "AlreadyClaimed",
  { pid: Schema.Int },
) {}
const Accounts = Schema.fromJsonString(
  Schema.Struct({ stage: Schema.String, next: Schema.Int }),
);

const record = (stack: LocalStack.Stack) => {
  const local = Option.getOrThrow(stack.local);
  return {
    stage: local.stage,
    apiPort: local.apiPort,
    ingestPort: local.ingestPort,
    webPort: local.webPort,
    adminPort: local.adminPort,
    logFile: local.logFile,
    pid: local.pid,
  };
};

const writeAtomically = (path: string, text: string) => {
  mkdirSync(Repository.ledger, { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
};

/**
 * Removes the file and the account counter, whoever wrote them: for a file
 * whose owner is dead.
 */
export const removeFiles = () => {
  rmSync(file, { force: true });
  rmSync(accountsFile, { force: true });
  try {
    rmdirSync(Repository.ledger);
  } catch {
    // Not empty: ledger entries still being cleaned up.
  }
};

/** Removes the file and the account counter if this process wrote them. */
const removeOwn = () => {
  const written = readSync();
  if (Option.isSome(written) && written.value.runner.pid === process.pid) {
    removeFiles();
  }
};

/**
 * Claims the file for this process, or fails with whoever holds it. The
 * claim is made whole elsewhere and linked into place, which either happens
 * or fails: two starters cannot both have it, and nobody reads half of it.
 * A file whose owner is dead is in nobody's way.
 */
const claim = (runner: ProcessTable.Recorded) =>
  Effect.gen(function* () {
    while (true) {
      const made = yield* Effect.sync(() => {
        mkdirSync(Repository.ledger, { recursive: true });
        const temporary = `${file}.${process.pid}.claim`;
        const text: Claim = { runner, starting: true };
        writeFileSync(temporary, JSON.stringify(text, null, 2));
        try {
          linkSync(temporary, file);
          return true;
        } catch {
          return false;
        } finally {
          rmSync(temporary, { force: true });
        }
      });
      if (made) return;
      const held = yield* read;
      const table = yield* ProcessTable.snapshot;
      if (
        Option.isSome(held) &&
        ProcessTable.sameAs(table, held.value.runner) !== undefined
      ) {
        return yield* new AlreadyClaimed({ pid: held.value.runner.pid });
      }
      yield* Effect.sync(removeFiles);
    }
  });

/**
 * Which stacks a set of instances has: both, or only the one with sign-in
 * off, for a run of journeys that use only it.
 */
export type Stacks = "both" | "open";

/**
 * The stacks journeys under these paths need: only the one with sign-in off
 * when every path is under `e2e/journeys/local`, whose journeys never reach
 * the other; both otherwise, every journey included. Each hosted journey
 * has a `dh` whose `--local` is the stack with sign-in off, and two run
 * commands there.
 */
export const stacksFor = (paths: ReadonlyArray<string>): Stacks =>
  paths.length > 0 &&
  paths.every((path) => /^(\.\/)?e2e\/journeys\/local(\/|$)/.test(path))
    ? "open"
    : "both";

/** Whether these instances have what a run that needs `stacks` uses. */
export const serves = (instances: Instances, stacks: Stacks): boolean =>
  stacks === "open" || instances.hosted !== null;

/**
 * Starts Acme and the stacks asked for (both, at the same time), and
 * describes them in the file until the scope closes. Closing it stops them
 * all and removes their files, as a run does. Fails with `AlreadyClaimed`
 * when another process has instances up or is starting them. `followEdits`
 * is for instances kept up while someone works (`e2e:up`): their Workers
 * are rebuilt when the source changes (`LocalStack`'s option).
 */
export const start = (options: {
  readonly followEdits: boolean;
  readonly stacks: Stacks;
}) =>
  Effect.gen(function* () {
    const startedAt = Date.now();
    const scope = yield* Effect.scope;
    const runner = yield* ProcessTable.self;
    if (runner === undefined) {
      return yield* Effect.die(
        new Error("this process is not in the process table"),
      );
    }
    // Claimed first, so released last: after the stacks have stopped.
    yield* Effect.acquireRelease(claim(runner), () => Effect.sync(removeOwn));
    const acme = yield* Layer.buildWithScope(Acme.local, scope);
    const pool = (stage: string) =>
      Array.from({ length: poolSize }, (_, n) => address(stage, n));
    const [open, hosted] = yield* Effect.all(
      [
        LocalStack.start({ signIn: false, followEdits: options.followEdits }),
        options.stacks === "both"
          ? Effect.map(
              LocalStack.start({
                signIn: true,
                allowlist: pool,
                followEdits: options.followEdits,
              }),
              Option.some,
            )
          : Effect.succeed(Option.none<LocalStack.Stack>()),
      ],
      { concurrency: 2 },
    ).pipe(Effect.provideContext(acme));
    const instances: Instances = {
      runner,
      acme: { url: Context.get(acme, Acme).url },
      open: record(open),
      hosted: Option.match(hosted, { onNone: () => null, onSome: record }),
      poolSize,
      startedInMillis: Date.now() - startedAt,
    };
    // Replaces the claim, in one step.
    yield* Effect.sync(() =>
      writeAtomically(file, JSON.stringify(instances, null, 2)),
    );
    return { instances, open, hosted };
  });

const readSync = (): Option.Option<Instances | Claim> => {
  try {
    return Schema.decodeUnknownOption(WrittenJson)(readFileSync(file, "utf8"));
  } catch {
    return Option.none();
  }
};

/**
 * The file as written, whoever wrote it, if it can be read: instances that
 * are up (`isUp`), or the claim of a process still starting them.
 */
export const read = Effect.sync(readSync);

/** How long a run waits for instances someone else is starting. */
const startingPatience = 480;

/**
 * The instances, if they are up: the file is there, its runner is alive,
 * and Acme and both stacks answer. A file whose runner is dead is removed.
 * If someone is still starting them, this waits until they are up.
 */
export const find: Effect.Effect<
  Option.Option<Instances>,
  never,
  ChildProcessSpawner.ChildProcessSpawner
> = Effect.gen(function* () {
  let found = Option.none<Instances>();
  // Instances that are still starting are waited for, not doubled.
  for (let waited = 0; waited <= startingPatience; waited++) {
    const written = yield* read;
    if (Option.isNone(written)) return Option.none();
    const table = yield* ProcessTable.snapshot;
    if (ProcessTable.sameAs(table, written.value.runner) === undefined) {
      yield* Effect.sync(removeFiles);
      return Option.none();
    }
    if (isUp(written.value)) {
      found = Option.some(written.value);
      break;
    }
    yield* Effect.sleep("250 millis");
  }
  if (Option.isNone(found)) return found;
  const { acme, open, hosted } = found.value;
  const http = yield* HttpClient.HttpClient;
  // A run starts a dozen workers at once, each checking every address, on a
  // machine already busy with the stacks: one answer can take more than two
  // seconds. A worker that gave up at once would start a world of its own,
  // which takes two minutes, so each address is given a few tries, and a
  // slow one is reported.
  const answers = (url: string) => {
    let tries = 0;
    return Effect.suspend(() => {
      tries += 1;
      return http.get(url).pipe(Effect.timeout("2 seconds"));
    }).pipe(
      Effect.retry({ times: 4, schedule: Schedule.spaced("500 millis") }),
      Effect.isSuccess,
      Effect.tap((answered) =>
        tries === 1
          ? Effect.void
          : Console.error(
              `e2e: ${url} ${answered ? "answered" : "did not answer"} after ${tries} tries.`,
            ),
      ),
    );
  };
  const all = yield* Effect.all(
    [
      answers(`${acme.url}/health`),
      answers(`http://localhost:${open.apiPort}/v1/whoami`),
      answers(`http://localhost:${open.ingestPort}/`),
      ...(hosted === null
        ? []
        : [
            answers(`http://localhost:${hosted.apiPort}/api/auth/ok`),
            answers(`http://localhost:${hosted.ingestPort}/`),
          ]),
    ],
    { concurrency: 5 },
  );
  return all.every(Boolean) ? found : Option.none();
}).pipe(Effect.provide(FetchHttpClient.layer));

/** A stack someone else started, from its record. */
export const attachedStack = (
  record: typeof StackRecord.Type,
  signIn: boolean,
): LocalStack.Stack => ({
  name: record.stage,
  signIn,
  apiUrl: `http://localhost:${record.apiPort}`,
  ingestUrl: `http://localhost:${record.ingestPort}`,
  webUrl: `http://localhost:${record.webPort}`,
  adminUrl: `http://localhost:${record.adminPort}`,
  local: Option.some(record),
  tail: (lines = 60) =>
    Effect.sync(() => {
      try {
        return readFileSync(record.logFile, "utf8")
          .trimEnd()
          .split("\n")
          .slice(-lines)
          .join("\n");
      } catch {
        return `(no log at ${record.logFile})`;
      }
    }),
});

/**
 * Takes the next `count` addresses of the pool, for this hosted stage,
 * under a lock that other workers and runs respect.
 */
export const takeAccounts = (stage: string, count: number) =>
  Effect.gen(function* () {
    const lock = `${accountsFile}.lock`;
    // `mkdir` either makes the directory or fails: a lock without races.
    yield* Effect.try(() => mkdirSync(lock)).pipe(
      Effect.retry({ times: 500, schedule: Schedule.spaced("10 millis") }),
      Effect.orDie,
    );
    return yield* Effect.sync(() => {
      try {
        const current = existsSync(accountsFile)
          ? Schema.decodeUnknownOption(Accounts)(
              readFileSync(accountsFile, "utf8"),
            )
          : Option.none();
        const next =
          Option.isSome(current) && current.value.stage === stage
            ? current.value.next
            : 0;
        writeAtomically(
          accountsFile,
          JSON.stringify({ stage, next: next + count }),
        );
        return { from: next, to: next + count };
      } finally {
        rmdirSync(lock);
      }
    });
  });

/** How many addresses runs have taken from the pool so far. */
export const accountsTaken = Effect.sync(() => {
  if (!existsSync(accountsFile)) return 0;
  const current = Schema.decodeUnknownOption(Accounts)(
    readFileSync(accountsFile, "utf8"),
  );
  return Option.isSome(current) ? current.value.next : 0;
});
