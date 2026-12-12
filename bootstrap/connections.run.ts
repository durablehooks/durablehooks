/**
 * Optional account setup for hosted OAuth. Keeping this stack separate lets
 * an operator register clients independently of billing and account changes.
 * No tenant, billing or Polar administrator credentials are required.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Alchemy from "alchemy";
import { Effect, Layer } from "effect";
import { fileURLToPath } from "node:url";
import {
  connectionApps,
  githubCredentials,
  githubId,
  githubSecret,
} from "./src/ConnectionApps.ts";
import { filesSetting } from "./src/EnvFiles.ts";
import { PolarOAuthProvider } from "./src/PolarOAuth.ts";

export default Alchemy.Stack(
  "DurablehooksConnections",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      GitHub.providers(),
      PolarOAuthProvider(),
    ),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    if (
      (yield* Alchemy.Stage) !== "prod" ||
      (yield* Alchemy.AlchemyContext).dev
    )
      return yield* Effect.die(
        new Error(
          "Connection registration is only available through the production connections bootstrap.",
        ),
      );
    const root = fileURLToPath(new URL("..", import.meta.url));
    if (
      filesSetting(root, new RegExp(`^(${githubId}|${githubSecret})$`)).length >
      0
    )
      return yield* Effect.die(
        new Error(
          "Remove GitHub OAuth settings from .env files. Supply both values from the shell or omit them.",
        ),
      );
    const github = yield* githubCredentials(
      process.env[githubId] ?? "",
      process.env[githubSecret] ?? "",
    ).pipe(Effect.orDie);
    return yield* connectionApps(github);
  }).pipe(Alchemy.RemovalPolicy.protect()),
);
