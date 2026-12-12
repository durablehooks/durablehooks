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
