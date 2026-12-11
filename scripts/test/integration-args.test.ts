/**
 * How `bun run test:integration` reads what it is given (`RunArgs.ts`):
 * files only where an argument names one, every other argument passed to
 * each lane's `bun test` with its value; when a run is narrowed by name,
 * so the budget's check for exceptions that did not run is left out
 * (`Budget.filtered`); and the stage each lane deploys to (`Lanes.ts`).
 */
import { describe, expect, test } from "bun:test";
import * as Budget from "../../test/integration/Budget.ts";
import * as Lanes from "../../test/integration/Lanes.ts";
import * as RunArgs from "../../test/integration/RunArgs.ts";

const deliver = "test/integration/deliver.test.ts";
const relay = "test/integration/relay.test.ts";

/** Paths that exist, for the arguments that are not a test file's name. */
const existing = new Set(["test/integration/some-folder"]);

const read = (...argv: ReadonlyArray<string>): RunArgs.RunArgs => {
  const parsed = RunArgs.parse(argv, (arg) => existing.has(arg));
  if (parsed._tag === "Refused") throw new Error(parsed.message);
  return parsed.args;
};

const refused = (...argv: ReadonlyArray<string>): string => {
  const parsed = RunArgs.parse(argv, (arg) => existing.has(arg));
  if (parsed._tag === "Read") throw new Error("read, not refused");
  return parsed.message;
};

describe("the integration runner's arguments", () => {
  test("a test file is a file to run, and nothing else is passed on", () => {
    expect(read(deliver, relay)).toMatchObject({
      files: [deliver, relay],
      passed: [],
      filtered: false,
    });
  });

  test("a name pattern's value goes with it, in either form, and narrows the run", () => {
    for (const argv of [
      [deliver, "-t", "retries"],
      [deliver, "-t=retries"],
      [deliver, "--test-name-pattern", "retries"],
      [deliver, "--test-name-pattern=retries"],
    ]) {
      const args = read(...argv);
      expect(args.files).toEqual([deliver]);
      expect(args.passed).toEqual(argv.slice(1));
      expect(args.filtered).toBe(true);
    }
  });

  test("a pattern that looks like a test file is still the pattern", () => {
    expect(read("-t", "deliver.test.ts", relay)).toMatchObject({
      files: [relay],
      passed: ["-t", "deliver.test.ts"],
    });
  });

  test("a lane's `bun test` finds its files the same way", () => {
    expect(
      RunArgs.testFiles([
        "test",
        "--config=test/integration/bunfig.toml",
        "-t",
        "receive.test.ts",
        deliver,
      ]),
    ).toEqual([deliver]);
  });

  test("bun test's other flags keep their values, and do not narrow the run", () => {
    expect(
      read("--timeout", "60000", deliver, "--rerun-each=2", "--bail", "3"),
    ).toMatchObject({
      files: [deliver],
      passed: ["--timeout", "60000", "--rerun-each=2", "--bail", "3"],
      filtered: false,
    });
  });

  test("a flag whose value may be left out takes the next only when it fits", () => {
    expect(read("--bail", deliver)).toMatchObject({
      files: [deliver],
      passed: ["--bail"],
    });
    expect(read("--changed", "main", deliver)).toMatchObject({
      files: [deliver],
      passed: ["--changed", "main"],
    });
  });

  test("`--only` narrows the run", () => {
    expect(read(deliver, "--only")).toMatchObject({
      passed: ["--only"],
      filtered: true,
    });
  });

  test("a path that exists is a file to run, and a word that is not is passed on", () => {
    expect(read("test/integration/some-folder", "retries")).toMatchObject({
      files: ["test/integration/some-folder"],
      passed: ["retries"],
    });
  });

  test("its own flags are read in either form, and never passed on", () => {
    expect(
      read(
        "--lane",
        "hosted",
        "--lane=mail",
        "--concurrency=2",
        "--logs",
        "/tmp/logs",
        "--timings=t.json",
        "--update-timings",
      ),
    ).toEqual({
      files: [],
      lanes: ["hosted", "mail"],
      concurrency: 2,
      logs: "/tmp/logs",
      timings: "t.json",
      updateTimings: true,
      passed: [],
      filtered: false,
    });
  });

  test("a concurrency that is not a whole number from 1 is refused", () => {
    for (const value of ["two", "0", "-1", "1.5", ""]) {
      expect(refused(`--concurrency=${value}`)).toContain("--concurrency");
    }
    expect(refused("--concurrency")).toContain("needs a value");
  });
});

describe("a run narrowed by name", () => {
  const whole = { env: {}, argv: ["bun", "test", deliver], sources: [] };

  test("a whole run is not, so an exception that did not run is reported", () => {
    expect(Budget.filtered(whole)).toBe(false);
    expect(
      Budget.filtered({ ...whole, sources: ['it.effect("a test", () => {})'] }),
    ).toBe(false);
  });

  test("the runner's word, a pattern given by hand, or `.only` in a file", () => {
    expect(
      Budget.filtered({ ...whole, env: { DURABLEHOOKS_TEST_FILTERED: "1" } }),
    ).toBe(true);
    expect(
      Budget.filtered({ ...whole, env: { DURABLEHOOKS_TEST_FILTERED: "" } }),
    ).toBe(false);
    expect(
      Budget.filtered({ ...whole, argv: [...whole.argv, "-t", "watcher"] }),
    ).toBe(true);
    expect(
      Budget.filtered({
        ...whole,
        argv: [...whole.argv, "--test-name-pattern=watcher"],
      }),
    ).toBe(true);
    for (const source of [
      'test.only("a", () => {})',
      'describe.only("a", () => {})',
      'it.effect.only("a", () => Effect.void)',
    ]) {
      expect(Budget.filtered({ ...whole, sources: [source] })).toBe(true);
    }
  });
});

describe("a lane's stage", () => {
  test("is made from the base every lane shares, never from another lane's", () => {
    expect(Lanes.baseStageOf({}, "test_me")).toBe("test_me");
    // A stage the shell set is the base, so each lane still has its own.
    const shell = { ALCHEMY_TEST_STAGE: "test_ci" };
    expect(Lanes.baseStageOf(shell, "test_ci")).toBe("test_ci");
    // Inside a lane, the base is what the runner said, not the lane's stage.
    const lane = {
      ALCHEMY_TEST_STAGE: "test_ci_open",
      [Lanes.baseStageSetting]: "test_ci",
    };
    expect(
      Lanes.stageOf(Lanes.baseStageOf(lane, lane.ALCHEMY_TEST_STAGE), "open"),
    ).toBe("test_ci_open");
  });
});
