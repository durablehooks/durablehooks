/** The outer runner must make coverage explicit and keep failure diagnostics safe for CI. */
import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveFailure, watchStack } from "../support/BrowserFailure.ts";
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

test("a CI failure keeps request outcomes and only counts new stack events", () => {
  const scratch = mkdtempSync(join(tmpdir(), "stack-test-"));
  const path = join(scratch, "private.log");
  let directory: string | undefined;
  try {
    writeFileSync(path, "ERROR: before the test\n");
    const open = watchStack(path);
    appendFileSync(
      path,
      "WARN [Better Auth]: secret message\nsend_email binding called with secret\n",
    );
    const hosted = watchStack(path);
    const counts = open();
    rmSync(path);
    directory = saveFailure(
      "journeys/local/sample.e2e.ts",
      12,
      [
        { source: "console", text: "secret" },
        {
          source: "network",
          step: 2,
          text: "POST http://localhost:1234/api/auth/sign-in/email?code=secret 415 secret",
        },
        { source: "network", text: "GET /v1/workspaces/secret 403 Forbidden" },
        { source: "network", text: "GET /secret net::ERR_FAILED" },
      ],
      () => ({ open: counts, hosted: hosted() }),
    );
    expect(readdirSync(directory)).toEqual(["failure.json"]);
    const report = readFileSync(join(directory, "failure.json"), "utf8");
    expect(report).not.toContain("secret");
    expect(JSON.parse(report)).toEqual({
      file: "journeys/local/sample.e2e.ts",
      line: 12,
      network: [
        {
          step: 3,
          method: "POST",
          operation: "/api/auth/sign-in",
          status: 415,
        },
        { method: "GET", operation: "/v1/workspaces", status: 403 },
        { operation: "unclassified" },
      ],
      stacksDuringTest: {
        open: {
          workerErrors: 0,
          authWarnings: 1,
          sessionErrors: 0,
          storeErrors: 0,
          mailAttempts: 1,
        },
        hosted: null,
      },
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});
