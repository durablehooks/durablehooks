// Exercise both halves of the contract with deliberately broken receivers.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

if (process.env.FIXED_STATUS === "exit") process.exit(0);

export default function broken(request, response) {
  request.resume();
  response.writeHead(Number(process.env.FIXED_STATUS)).end();
}

if (import.meta.main) {
  for (const code of [204, 401, "exit"]) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./run.mjs", import.meta.url))],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FIXED_STATUS: String(code),
          INPUT_HANDLER: fileURLToPath(import.meta.url),
          INPUT_PROVIDER: "shopify",
          INPUT_EVENT: "orders/paid",
          INPUT_PATH: "/webhooks",
        },
      },
    );
    assert.equal(result.status, 1);
    if (code === "exit") {
      assert.match(
        result.stderr,
        /Handler exited before completing both checks/,
      );
      continue;
    }
    assert.match(result.stderr, new RegExp("Attempt +1 +" + code));
    assert.equal(result.stderr.includes("--fault tampered"), code === 204);
  }
}
