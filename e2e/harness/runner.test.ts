/** The outer runner must make coverage explicit and keep failure diagnostics safe for CI. */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { stackStatus } from "../support/Diagnostics.ts";
import * as Repository from "../support/Repository.ts";

test("runner flags alone cannot silently select only Bun journeys", async () => {
  const child = Bun.spawn(
    [process.execPath, "e2e/run.ts", "--timeout", "120000"],
    {
      cwd: Repository.root,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [exit, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(exit).toBe(2);
  expect(err).toContain("test:browser");
  expect(out).toBe("");
});

test("CI stack diagnostics expose only service status, even on failure", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return new Response("private body", {
        status: new URL(request.url).pathname === "/api/auth/ok" ? 503 : 200,
        headers: { "set-cookie": "session=private" },
      });
    },
  });
  try {
    if (server.port === undefined) throw new Error("Expected a TCP listener");
    const stack = {
      stage: "private stage",
      logFile: "private path",
      pid: process.pid,
      apiPort: server.port,
      ingestPort: server.port,
      webPort: server.port,
      adminPort: server.port,
    };
    const status = await Effect.runPromise(
      stackStatus({
        acme: { url: server.url.origin },
        open: stack,
        hosted: stack,
      }),
    );
    expect(status).toEqual({
      acme: 200,
      open: { api: 200, ingest: 200, web: 200, admin: 200 },
      hosted: { api: 503, ingest: 200, web: 200, admin: 200 },
    });
  } finally {
    await server.stop(true);
  }
});
