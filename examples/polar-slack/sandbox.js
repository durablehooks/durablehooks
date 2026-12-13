/** Run the CLI against the real example handler. Only Slack is
 * simulated. A private project and an ephemeral port keep this repeatable. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { handler } from "./handler.js";

// A checkout can run this before the CLI has been published or installed.
// When the example is copied into another project, use its installed dh.
const source = join(import.meta.dir, "../../apps/cli/src/main.ts");
const command = (await Bun.file(source).exists())
  ? [process.execPath, source]
  : ["dh"];
const project = await mkdtemp(join(tmpdir(), "polar-slack-"));
const db = new Database(":memory:");
let server;
try {
  const dh = async (args, expected = 0) => {
    console.log("$ dh", ...args);
    const child = Bun.spawn([...command, ...args, "--json"], {
      cwd: project,
      env: {
        PATH: Bun.env.PATH,
        HOME: project,
        DURABLEHOOKS_CONFIG_DIR: join(project, "config"),
        DURABLEHOOKS_HOSTED_API_URL: "http://127.0.0.1:1",
        DURABLEHOOKS_NO_UPDATE_CHECK: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    assert.equal(code, expected, error.trim());
    return JSON.parse(output);
  };
  let receive;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      receive ? receive(request) : new Response(null, { status: 503 }),
  });
  const config = await dh([
    "dev",
    "billing",
    "--as",
    "polar",
    "--to",
    server.url.origin + "/polar",
  ]);
  let unavailable = true;
  const messages = [];
  receive = handler({
    secret: await Bun.file(config.signingKeyFile).text(),
    db,
    post: async (text) => {
      if (unavailable) throw new Error("Simulated Slack outage");
      messages.push(text);
    },
  });
  const trigger = ["trigger", "billing", "subscription.active", "--dev"];
  const failed = await dh(trigger, 1);
  assert.equal(failed.attempts[0].status, 503);
  console.log(
    "503 · Slack is unavailable. Restoring it and replaying the delivery.",
  );
  unavailable = false;
  const recovered = await dh(["replay", failed.id]);
  assert.equal(recovered.id, failed.id);
  assert.deepEqual(
    recovered.attempts.map((a) => a.status),
    [503, 204],
  );
  console.log("204 ·", messages[0]);
  const duplicate = await dh(["replay", failed.id]);
  assert.equal(duplicate.attempts[2].status, 204);
  console.log("204 · Duplicate ignored.");
  const invalid = await dh([...trigger, "--fault", "tampered"]);
  assert.equal(invalid.ok, true);
  assert.equal(invalid.attempts[0].status, 401);
  assert.deepEqual(messages, ["Subscription activated"]);
  console.log("401 · Tampered event rejected. One notification.");
} finally {
  await server?.stop(true);
  db.close();
  await rm(project, { recursive: true, force: true });
}
