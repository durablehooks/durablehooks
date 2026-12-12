/** Sandbox only. Forward just /v1/billing/polar to the local API before
 * running this. No GitHub or account bootstrap, no printed credentials. */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Console, Effect, Redacted } from "effect";
import { filesSetting } from "./src/EnvFiles.ts";
import {
  accessToken,
  credentials,
  inspect,
  setupToken,
  SetupError,
} from "./src/PolarCatalog.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const main = Effect.gen(function* () {
  const [origin, flag, ...rest] = process.argv.slice(2);
  if (!origin || (flag !== undefined && flag !== "--plan") || rest.length)
    return yield* new SetupError({
      message:
        "Usage: bun run bootstrap:polar:sandbox https://your-tunnel.example [--plan]",
    });
  if (filesSetting(root, /^DURABLEHOOKS_POLAR_(SETUP|ACCESS)_TOKEN$/).length)
    return yield* new SetupError({
      message:
        "Keep Polar tokens in the shell only. Remove them from workspace env files.",
    });
  const tokens = yield* credentials(
    process.env[setupToken] ?? "",
    process.env[accessToken] ?? "",
    "sandbox",
  );
  if (!tokens)
    return yield* new SetupError({
      message: "Supply a sandbox DURABLEHOOKS_POLAR_ACCESS_TOKEN.",
    });
  const plan = yield* inspect(tokens, fetch, origin);
  if (flag === "--plan") {
    yield* Console.log(
      plan.missing.length
        ? "Would create " + plan.missing.join(", ")
        : "Sandbox catalog is current.",
    );
    return 0;
  }
  const { catalog, signing } = yield* plan.apply;
  const env = { ...process.env };
  delete env[setupToken];
  delete env.DURABLEHOOKS_POLAR_SIMULATOR;
  return yield* Effect.promise(
    () =>
      Bun.spawn(["bun", "alchemy", "dev", "--stage", "dev_polar"], {
        cwd: root,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
        env: {
          ...env,
          // A one-off verification run uses the same watcher-free builds
          // as integration tests. Watching all Workers exhausts file
          // descriptors on macOS, leaving queues without consumers.
          ALCHEMY_DEV_BUNDLE_CACHE: join(root, ".alchemy", "bundle-cache"),
          DURABLEHOOKS_AUTH: "true",
          DURABLEHOOKS_BILLING: "true",
          DURABLEHOOKS_MAIL_FROM: "noreply@mail.example.test",
          DURABLEHOOKS_POLAR_SANDBOX: "true",
          DURABLEHOOKS_POLAR_CATALOG: catalog,
          DURABLEHOOKS_POLAR_WEBHOOK_SECRET: Redacted.value(signing),
        },
      }).exited,
  );
});
process.exitCode = await Effect.runPromise(
  main.pipe(
    Effect.catch((error) => Console.error(error.message).pipe(Effect.as(1))),
  ),
);
