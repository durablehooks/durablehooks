// Serve the caller's listener on a private ephemeral port. Keep the CLI,
// signing key and delivery history outside the caller's checkout.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { promisify } from "node:util";

const run = promisify(execFile);
const {
  INPUT_HANDLER: handler,
  INPUT_PROVIDER: provider,
  INPUT_EVENT: event,
  INPUT_PATH: path,
} = process.env;
if (
  !handler ||
  !/^[a-z][a-z0-9-]*$/.test(provider ?? "") ||
  !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]*$/.test(event ?? "") ||
  !path?.startsWith("/") ||
  /[?#\\]/.test(path)
) {
  throw new Error(
    "Supply a handler, provider, event and URL path without query or fragment.",
  );
}

// A listener may keep connections open or call process.exit(0). Only a
// completion message after both deliveries counts as success.
if (isMainThread) {
  const cwd = await mkdtemp(join(tmpdir(), "dh-action-"));
  try {
    const worker = new Worker(new URL(import.meta.url), { workerData: cwd });
    try {
      const [result] = await Promise.race([
        once(worker, "message"),
        once(worker, "exit"),
      ]);
      if (result !== "passed")
        throw new Error("Handler exited before completing both checks.");
    } finally {
      await worker.terminate();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
} else {
  const cwd = workerData;
  const server = createServer();
  try {
    await run(
      "npm",
      [
        "install",
        "--prefix",
        cwd,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "durablehooks@0.0.6",
      ],
      { cwd, timeout: 60000 },
    );
    const dh = async (...args) => {
      const result = await run(
        process.execPath,
        [join(cwd, "node_modules/durablehooks/dh.js"), ...args],
        {
          cwd,
          timeout: 30000,
          env: {
            PATH: process.env.PATH,
            HOME: cwd,
            DURABLEHOOKS_CONFIG_DIR: join(cwd, "config"),
          },
        },
      );
      return result.stdout;
    };
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const to = "http://127.0.0.1:" + server.address().port + path;
    const target = JSON.parse(await dh("dev", provider, "--to", to, "--json"));
    if (!target.signingKeyFile)
      throw new Error("Choose a provider with a signing preset.");
    const key = (await readFile(target.signingKeyFile, "utf8")).trim();
    if (process.env.GITHUB_ACTIONS === "true")
      console.log("::add-mask::" + key);
    process.env.DURABLEHOOKS_SIGNING_SECRET = key;
    if (provider === "stripe") process.env.STRIPE_WEBHOOK_SECRET = key;
    const listener = await import(pathToFileURL(resolve(handler)));
    server.on("request", listener.default);
    const trigger = [
      "trigger",
      provider,
      event,
      "--dev",
      "--seed",
      "durablehooks-action",
    ];
    console.log(await dh(...trigger));
    console.log(await dh(...trigger, "--fault", "tampered"));
  } finally {
    server.close();
    server.closeAllConnections();
  }
  parentPort.postMessage("passed");
}
