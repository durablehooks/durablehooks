/**
 * How `run.ts` reads its arguments, apart from running anything, so every
 * form is tested (`scripts/test/integration-args.test.ts`).
 *
 * An argument is a file to run only when it names one: a test file's name,
 * or a path that exists. Everything else is a flag, ours or `bun test`'s,
 * and a flag's value goes with it, written `--flag=value` or
 * `--flag value`: so `-t retries` passes the pattern to every lane, and is
 * never taken for a file in no lane. `bun test`'s flags that take a value
 * are listed here, from `bun test --help`; one this list does not know
 * takes its value only as `--flag=value`.
 */

/** Our own flags, each taking a value. */
const ourValued = ["--lane", "--concurrency", "--logs", "--timings"];

/** Our own switch. */
const ourSwitch = "--update-timings";

/** `bun test`'s flags that always take a value. */
const bunValued = new Set([
  "-t",
  "--test-name-pattern",
  "--timeout",
  "--rerun-each",
  "--retry",
  "--seed",
  "--coverage-reporter",
  "--coverage-dir",
  "--reporter",
  "--reporter-outfile",
  "--reporter-junit-suites",
  "--max-concurrency",
  "--path-ignore-patterns",
  "--parallel-delay",
  "--files-from",
  "--shard",
  "--environment",
  "--globals",
  "--preload",
  "--config",
  "-c",
]);

/**
 * `bun test`'s flags whose value may be left out: the next argument is
 * theirs only when it is a number (`--bail 3`), or for `--changed` and
 * `--isolate`, when it is neither a flag nor a file.
 */
const bunOptional: Readonly<Record<string, "number" | "word">> = {
  "--bail": "number",
  "--parallel": "number",
  "--changed": "word",
  "--isolate": "word",
};

/** The flags that run only some of a file's tests. */
const nameFilters = new Set(["-t", "--test-name-pattern", "--only"]);

/** Whether `arg` names a test file by its name alone. */
const testFileName = /(\.|_)(test|spec)\.[cm]?[jt]sx?$/;

export interface RunArgs {
  /** The files named, as given. */
  readonly files: ReadonlyArray<string>;
  readonly lanes: ReadonlyArray<string>;
  /** `--concurrency`, when given. */
  readonly concurrency: number | undefined;
  readonly logs: string | undefined;
  readonly timings: string | undefined;
  readonly updateTimings: boolean;
  /** What every lane's `bun test` is given, flags and their values. */
  readonly passed: ReadonlyArray<string>;
  /** Whether `passed` runs only some of each file's tests (`-t`, `--only`). */
  readonly filtered: boolean;
}

export type Parsed =
  | { readonly _tag: "Read"; readonly args: RunArgs }
  | { readonly _tag: "Refused"; readonly message: string };

/** A flag's name, without any `=value`. */
const nameOf = (arg: string): string => {
  const at = arg.indexOf("=");
  return at === -1 ? arg : arg.slice(0, at);
};

/**
 * Reads `argv` (what follows the script). `isPath` says whether an
 * argument is a path that exists.
 */
export const parse = (
  argv: ReadonlyArray<string>,
  isPath: (arg: string) => boolean,
): Parsed => {
  const isFile = (arg: string) =>
    !arg.startsWith("-") && (testFileName.test(arg) || isPath(arg));
  const files: Array<string> = [];
  const passed: Array<string> = [];
  const ours: Record<string, Array<string>> = {};
  let updateTimings = false;
  let filtered = false;
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] as string;
    const next = argv[at + 1];
    const name = nameOf(arg);
    const inline = name !== arg;
    if (ourValued.includes(name)) {
      const value = inline ? arg.slice(name.length + 1) : next;
      if (value === undefined) {
        return { _tag: "Refused", message: `${name} needs a value.` };
      }
      if (!inline) at++;
      (ours[name] ??= []).push(value);
    } else if (arg === ourSwitch) {
      updateTimings = true;
    } else if (arg.startsWith("-")) {
      if (nameFilters.has(name)) filtered = true;
      passed.push(arg);
      const optional = bunOptional[name];
      const takes =
        !inline &&
        next !== undefined &&
        (bunValued.has(name) ||
          (optional === "number" && /^\d+$/.test(next)) ||
          (optional === "word" && !next.startsWith("-") && !isFile(next)));
      if (takes) {
        passed.push(next);
        at++;
      }
    } else if (isFile(arg)) {
      files.push(arg);
    } else {
      passed.push(arg);
    }
  }
  const concurrencies = ours["--concurrency"] ?? [];
  const given = concurrencies.at(-1);
  if (given !== undefined && !/^[1-9]\d*$/.test(given)) {
    return {
      _tag: "Refused",
      message: `--concurrency is how many lanes run at once, a whole number from 1: not ${given}.`,
    };
  }
  return {
    _tag: "Read",
    args: {
      files,
      lanes: ours["--lane"] ?? [],
      concurrency: given === undefined ? undefined : Number(given),
      logs: ours["--logs"]?.at(-1),
      timings: ours["--timings"]?.at(-1),
      updateTimings,
      passed,
      filtered,
    },
  };
};

/**
 * Whether a `bun test` given `argv` runs only some of each file's tests:
 * for the preload of a lane run by hand.
 */
export const filtersNames = (argv: ReadonlyArray<string>): boolean =>
  argv.some((arg) => nameFilters.has(nameOf(arg)));

/**
 * The test files a `bun test` given `argv` runs, by their names: for the
 * preload, which finds its lane by them.
 */
export const testFiles = (
  argv: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const parsed = parse(argv, () => false);
  return parsed._tag === "Read"
    ? parsed.args.files.filter((arg) => testFileName.test(arg))
    : [];
};
