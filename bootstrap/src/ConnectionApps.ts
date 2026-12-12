/** The production environment belongs to the account bootstrap. Only these
 * three independent credentials belong to the connections stack. */
import * as GitHub from "@alchemy.run/github";
import * as Alchemy from "alchemy";
import { Effect, Redacted, Schema } from "effect";
import {
  deploymentValue,
  PolarOAuth,
  RegistrationError,
} from "./PolarOAuth.ts";

export const githubId = "DURABLEHOOKS_GITHUB_CLIENT_ID";
export const githubSecret = "DURABLEHOOKS_GITHUB_CLIENT_SECRET";
const value = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isPattern(/^\S+$/),
);
export const githubCredentials = (id: string, secret: string) =>
  !id && !secret
    ? Effect.succeed(undefined)
    : Schema.is(value)(id) && Schema.is(value)(secret)
      ? Effect.succeed(deploymentValue(id, Redacted.make(secret)))
      : Effect.fail(
          new RegistrationError({
            message:
              "Supply both GitHub OAuth values from the shell or omit both.",
          }),
        );

const target = {
  owner: "durablehooks",
  repository: "durablehooks",
  environment: "production",
};
export const connectionApps = Effect.fn("ConnectionApps.provision")(function* (
  github?: Redacted.Redacted<string>,
) {
  for (const app of ["polar", "polar-sandbox"] as const) {
    const sandbox = app === "polar-sandbox";
    const id = sandbox ? "PolarSandbox" : "Polar";
    const client = yield* PolarOAuth(id + "OAuth", { app });
    yield* GitHub.Secret(id + "Credentials", {
      ...target,
      name: sandbox
        ? "DURABLEHOOKS_CONNECTION_POLAR_SANDBOX"
        : "DURABLEHOOKS_CONNECTION_POLAR",
      value: client.credentials,
    });
  }
  if (github) {
    yield* GitHub.Secret("GitHubCredentials", {
      ...target,
      name: "DURABLEHOOKS_CONNECTION_GITHUB",
      value: github,
    }).pipe(Alchemy.RemovalPolicy.retain(), Alchemy.AdoptPolicy.adopt(true));
  }
  return {
    polar: "production and sandbox",
    github: github ? "supplied" : "unchanged",
  };
});
