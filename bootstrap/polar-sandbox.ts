/** Sandbox only. Forward just /v1/billing/polar to the local API before
 * running this. No GitHub or account bootstrap, no printed credentials. */
import { devNull } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Console, Effect, Exit, Redacted } from "effect";
import { filesSetting } from "./src/EnvFiles.ts";
import {
  accessToken,
  cleanupSandbox,
  credentials,
  inspect,
  type Send,
  setupToken,
  SetupError,
} from "./src/PolarCatalog.ts";

export const sandbox = Effect.fn("Polar.sandbox")(function* (
  root: string,
  args: readonly string[],
  shell: Readonly<Record<string, string | undefined>>,
  send: Send,
) {
  const [origin, flag, ...rest] = args;
  if (
    !origin ||
    (flag !== undefined && flag !== "--plan" && flag !== "--cleanup") ||
    rest.length
  )
    return yield* new SetupError({
      message:
        "Usage: bun run bootstrap:polar:sandbox https://your-tunnel.example [--plan|--cleanup]",
    });
  if (filesSetting(root, /^DURABLEHOOKS_POLAR_(SETUP|ACCESS)_TOKEN$/).length)
    return yield* new SetupError({
      message:
        "Keep Polar tokens in the shell only. Remove them from workspace env files.",
    });
  const tokens = yield* credentials(
    shell[setupToken] ?? "",
    shell[accessToken] ?? "",
    "sandbox",
  );
  if (!tokens)
    return yield* new SetupError({
      message: "Supply a sandbox DURABLEHOOKS_POLAR_ACCESS_TOKEN.",
    });
  if (flag === "--cleanup") {
    yield* cleanupSandbox(tokens, origin, send);
    yield* Console.log("Sandbox webhook removed or already absent.");
    return 0;
  }
  const plan = yield* inspect(tokens, send, origin);
  if (flag === "--plan") {
    yield* Console.log(
      plan.missing.length
        ? "Would create " + plan.missing.join(", ")
        : "Sandbox catalog is current.",
    );
    return 0;
  }
  yield* Console.log(
    "Keep the tunnel until cleanup succeeds. If interrupted, run this command again with --cleanup.",
  );
  const { catalog, signing, webhookId } = yield* plan.apply;
  const env = { ...shell };
  delete env[setupToken];
  delete env.DURABLEHOOKS_POLAR_SIMULATOR;
  const result = yield* Effect.exit(
    Effect.tryPromise({
      try: async () => {
        // Run the CLI directly. Both Bun and Alchemy otherwise read .env
        // again, reintroducing the simulator after the filter above.
        const child = Bun.spawn(
          [
            process.execPath,
            "--no-env-file",
            "node_modules/.bin/alchemy",
            "dev",
            "--stage",
            "dev_polar",
            "--env-file",
            devNull,
          ],
          {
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
          },
        );
        const stop = () => child.kill("SIGTERM");
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        try {
          return await child.exited;
        } finally {
          process.off("SIGINT", stop);
          process.off("SIGTERM", stop);
        }
      },
      catch: () =>
        new SetupError({ message: "Could not start local Alchemy." }),
    }),
  );
  yield* cleanupSandbox(tokens, origin, send, webhookId);
  yield* Console.log("Sandbox webhook removed.");
  if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
  return result.value;
});
if (import.meta.main)
  process.exitCode = await Effect.runPromise(
    sandbox(
      fileURLToPath(new URL("..", import.meta.url)),
      process.argv.slice(2),
      process.env,
      fetch,
    ).pipe(
      Effect.catch((error) => Console.error(error.message).pipe(Effect.as(1))),
    ),
  );
