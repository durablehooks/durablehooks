/** `dh demo` keeps to a directory of its own and cleans up after a failure as
 * well as a pass. The packaged run is in `Package.test.ts`. */
import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Layer, Path } from "effect";
import { problem } from "../src/CommandResult.ts";
import * as Demo from "../src/Demo.ts";
import * as Dev from "../src/Development.ts";

const refused = (url: string) =>
  new Promise<boolean>((resolve) => {
    const req = request(url, { method: "POST", agent: false }, (res) => {
      res.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(true));
    req.end();
  });

/** A path service that fails when used: `Credentials.directory` is the only
 * way the demo's modules reach the config directory, its credentials and a
 * `dh dev` session, and it needs one. */
const noConfigDirectory = Layer.succeed(Path.Path)(
  new Proxy({} as Path.Path, {
    get: (_, key) => {
      throw new Error(
        "The demo looked for the config directory: " + String(key),
      );
    },
  }),
);

test("only dh demo leaves out the update check", () => {
  expect(Demo.requested(["demo"])).toBe(true);
  expect(Demo.requested(["--json", "demo"])).toBe(true);
  expect(Demo.requested(["--local", "demo"])).toBe(true);
  expect(Demo.requested(["--local", "false", "demo"])).toBe(true);
  expect(Demo.requested(["--json", "true", "demo"])).toBe(true);
  expect(Demo.requested(["--json", "yes", "--local", "off", "demo"])).toBe(
    true,
  );
  expect(Demo.requested(["--json", "true", "dev", "demo"])).toBe(false);
  expect(Demo.requested(["--api-url", "http://x", "demo", "--json"])).toBe(
    true,
  );
  expect(Demo.requested(["-e", "demo"])).toBe(false);
  expect(Demo.requested(["dev", "demo"])).toBe(false);
  expect(Demo.requested(["trigger", "polar", "demo"])).toBe(false);
  expect(Demo.requested([])).toBe(false);
  // Where the command is, for main.ts to ask the command's own rules.
  expect(Demo.commandAt(["--local", "false", "trigger", "--as", "x"])).toBe(2);
  expect(Demo.commandAt(["-e", "env_x"])).toBe(-1);
});

test("the next steps never replay a delivery that may have succeeded", () => {
  // Against a person's own handler the trigger can pass, and replaying a
  // pass runs its side effects again. A failed send names its own replay.
  expect(Demo.next.join("\n")).not.toContain("dh replay");
  expect(Demo.next).toContain("dh trigger polar subscription.active --dev");
  expect(Demo.next).toContain(
    "dh trigger polar subscription.active --dev --fault tampered",
  );
});

test("run through npx, the demo knows dh is not installed", () => {
  const global = "/usr/local/lib/node_modules/durablehooks/main.js";
  const fetched =
    "/Users/a/.npm/_npx/99b1dbc73013906e/node_modules/durablehooks/main.js";
  expect(Demo.fromNpx({ npm_command: "exec" }, fetched)).toBe(true);
  expect(Demo.fromNpx({ npm_lifecycle_event: "npx" }, global)).toBe(true);
  expect(Demo.fromNpx({}, fetched)).toBe(true);
  expect(
    Demo.fromNpx(
      {},
      "C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\1\\node_modules\\durablehooks\\main.js",
    ),
  ).toBe(true);
  expect(Demo.fromNpx({}, global)).toBe(false);
  expect(Demo.fromNpx({ npm_lifecycle_event: "test" }, global)).toBe(false);
  expect(Demo.fromNpx({}, undefined)).toBe(false);
});

test("passes without the config directory, and leaves nothing in its parent directory", async () => {
  const parent = await mkdtemp(join(tmpdir(), "dh-demo-test-"));
  try {
    const report = await Effect.runPromise(
      Demo.run(parent).pipe(Effect.provide(noConfigDirectory)),
    );
    expect(report.ok).toBe(true);
    expect(report.next).toContain("dh trigger polar subscription.active --dev");
    expect(report.notifications).toHaveLength(1);
    expect(await readdir(parent)).toEqual([]);
    expect(await refused(report.handler)).toBe(true);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("a failure part way still removes its directory and stops its handler", async () => {
  const parent = await mkdtemp(join(tmpdir(), "dh-demo-test-"));
  let url = "";
  try {
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* Demo.workspace(parent);
          const app = yield* Demo.handler(
            yield* Dev.signingKey(dir, Demo.source),
          );
          url = app.url;
          expect(yield* Effect.promise(() => refused(url))).toBe(false);
          return yield* problem("part way");
        }),
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(await readdir(parent)).toEqual([]);
    expect(await refused(url)).toBe(true);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
