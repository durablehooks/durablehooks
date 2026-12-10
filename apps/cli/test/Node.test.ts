/**
 * `dh` on Node, with no Bun on its code path: the CLI bundled for Node
 * (`Bun.build` with `target: "node"`, as Node cannot load the workspace's
 * TypeScript packages from `node_modules`), then run with `node` as a
 * person would run it. It shows its help, `dh apply` loads a `.ts` config
 * file (Node strips its types) and sends the routing in it, and `dh tail`
 * opens the relay's socket with the credential as a bearer token, which
 * only a WebSocket that sends headers can do.
 *
 * It needs Node 22.18 or later, the first to strip types without a flag.
 * Without one it skips and says so; with `DURABLEHOOKS_REQUIRE_NODE=1`, as
 * CI sets, it fails instead.
 *
 * Beside it, the rule that keeps `dh` portable: only `main.ts` names a
 * runtime. Everything else uses Effect's platform services or `node:`
 * modules, so the entry point's choice is the only one there is.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Node strips a `.ts` file's types without a flag from 22.18 on. */
const minimum = [22, 18] as const;

/**
 * The Node on the PATH, or why there is none to use. Bun puts a `node` of
 * its own on the PATH of what it runs when there is no other, which says it
 * is Node: it is asked whether it is Bun, so it is never taken for one.
 */
const findNode = ():
  | { readonly _tag: "Found"; readonly path: string }
  | { readonly _tag: "Missing"; readonly why: string } => {
  const path = Bun.which("node");
  if (path === null) {
    return { _tag: "Missing", why: "there is none" };
  }
  const answer = Bun.spawnSync([
    path,
    "-p",
    "JSON.stringify([process.versions.node, process.versions.bun ?? null])",
  ]);
  const [node, bun] = JSON.parse(
    answer.stdout.toString() || "[null, null]",
  ) as [string | null, string | null];
  if (bun !== null) {
    return { _tag: "Missing", why: `${path} is Bun ${bun}` };
  }
  const found = /^(\d+)\.(\d+)\./.exec(node ?? "");
  if (found === null) {
    return { _tag: "Missing", why: `${path} did not say its version` };
  }
  const [major, minor] = [Number(found[1]), Number(found[2])];
  return major > minimum[0] || (major === minimum[0] && minor >= minimum[1])
    ? { _tag: "Found", path }
    : { _tag: "Missing", why: `${path} is Node ${node}` };
};

const node = findNode();
const required = process.env["DURABLEHOOKS_REQUIRE_NODE"] === "1";
const skipped = node._tag === "Missing" && !required;

if (skipped) {
  console.warn(
    `Skipping dh on Node: it needs Node ${minimum.join(".")} or later on the PATH, and ${node.why}.`,
  );
}

const source = (path: string) => new URL(path, import.meta.url).pathname;

let directory = "";
let dh = "";

/** `dh` on Node: its exit code, stdout and stderr. */
const run = async (
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {},
) => {
  if (node._tag === "Missing") {
    throw new Error(`No Node to run dh with: ${node.why}.`);
  }
  const child = Bun.spawn([node.path, dh, ...args], {
    // Nothing of this machine's `dh`: its own config directory, no
    // variables but these and the PATH.
    env: {
      PATH: process.env["PATH"] ?? "",
      DURABLEHOOKS_CONFIG_DIR: join(directory, "config"),
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
};

describe.skipIf(skipped)("dh on Node", () => {
  beforeAll(async () => {
    expect(
      node,
      `dh on Node needs Node ${minimum.join(".")} or later on the PATH`,
    ).toMatchObject({ _tag: "Found" });
    directory = await mkdtemp(join(tmpdir(), "dh-node-"));
    const built = await Bun.build({
      entrypoints: [source("../src/main.ts")],
      target: "node",
      outdir: join(directory, "dist"),
      naming: "dh.mjs",
    });
    expect(built.success, built.logs.join("\n")).toBe(true);
    dh = join(directory, "dist", "dh.mjs");
  }, 60_000);

  afterAll(async () => {
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("shows its help", async () => {
    const { code, stdout } = await run(["--help"]);

    expect(code).toBe(0);
    expect(stdout).toContain("dh <subcommand>");
    expect(stdout).toContain("apply");
  });

  test("dh apply loads a .ts config file and sends its routing", async () => {
    const applied: Array<unknown> = [];
    using server = Bun.serve({
      port: 0,
      async fetch(request) {
        if (
          request.method === "PUT" &&
          new URL(request.url).pathname.endsWith("/routing")
        ) {
          applied.push(await request.json());
        }
        // Enough to end the command once the routing has been sent.
        return Response.json({ _tag: "Unexpected" }, { status: 500 });
      },
    });

    await run(
      ["apply", "--local", "-c", source("./fixtures/valid.config.ts")],
      {
        DURABLEHOOKS_DEV_API_PORT: String(server.port),
      },
    );

    expect(applied).toEqual([
      expect.objectContaining({
        destinations: expect.objectContaining({
          app: expect.objectContaining({ url: "http://localhost:3000/hooks" }),
          slow: expect.objectContaining({ timeoutSeconds: 5 }),
          mine: expect.objectContaining({ via: "listen" }),
        }),
      }),
    ]);
  });

  test("dh apply says why a config file is refused", async () => {
    const { code, stderr } = await run([
      "apply",
      "--local",
      "-c",
      source("./fixtures/misspelt-keys.config.ts"),
    ]);

    expect(code).not.toBe(0);
    expect(stderr).toContain('"verfiy" is not a key a source takes.');
  });

  test("dh tail opens the relay's socket with its bearer token", async () => {
    const authorizations: Array<string | null> = [];
    using server = Bun.serve({
      port: 0,
      fetch(request, server) {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/relay")) {
          authorizations.push(request.headers.get("authorization"));
          return server.upgrade(request) ? undefined : new Response(null);
        }
        if (path.endsWith("/presence")) {
          return Response.json({ listening: null });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
      websocket: {
        // "This dh is too old": the one close that stops `dh tail` at once.
        open: (socket) => socket.close(4002, "outdated"),
        message: () => {},
      },
    });

    const { stderr } = await run([
      "tail",
      "--api-url",
      `http://127.0.0.1:${server.port}`,
      "--api-key",
      "dh_test",
      "-e",
      "env_00000000000000000000000001",
    ]);

    expect(authorizations).toEqual(["Bearer dh_test"]);
    expect(stderr).toContain("this dh is too old");
  });
});

describe("only main.ts names a runtime", () => {
  const named = /\bBun\.|platform-bun|platform-node|from "bun"|"bun:/;

  test("no other module of dh does", async () => {
    const directory = source("../src");
    const files = await readdir(directory, { recursive: true });
    const naming: Array<string> = [];
    for (const file of files) {
      if (!file.endsWith(".ts") || file === "main.ts") {
        continue;
      }
      const text = await readFile(join(directory, file), "utf8");
      // A comment may name one; code may not.
      const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      if (named.test(code)) {
        naming.push(file);
      }
    }
    expect(naming).toEqual([]);
  });
});
