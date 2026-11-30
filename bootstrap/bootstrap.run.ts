/**
 * The bootstrap stack: what the Durablehooks stack (`alchemy.run.ts`) is
 * deployed into, and cannot make for itself, kept as code. Whoever runs
 * the service runs it from a laptop, never CI, with `bun run bootstrap`,
 * which names the `durablehooks` profile itself: the default profile is
 * someone's own account.
 *
 * It owns four things:
 *
 * - The operators' list: the `DURABLEHOOKS_OPERATORS` secret in the
 *   account's Secrets Store, which the admin and API Workers look up and
 *   read while they run (`OperatorListSecret`). Its value comes from
 *   `DURABLEHOOKS_OPERATORS` in the environment the bootstrap runs in, and
 *   nowhere else: no file holds it. It is checked first
 *   (`OperatorListValue`): unset, empty, or naming something that is not an
 *   address, it stops the run before anything is planned, so a run without
 *   it can never empty the list. Running it again with another list
 *   changes the list; the Workers see it within 30 seconds, with no deploy.
 *   Alchemy compares the list with the one it last wrote, not with what
 *   the store holds, so a change made in the Cloudflare dashboard stays
 *   until the bootstrap is run with a different list. Change it only here.
 * - CI's Cloudflare token, an account token with exactly what a deploy of
 *   `prod` needs (`CiDeployToken`). Cloudflare shows its value once, when
 *   it is made; Alchemy keeps it in this stack's state and gives it to
 *   GitHub, and nobody sees it.
 * - The GitHub environment `production`, which only `main` may deploy
 *   from, and its secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
 * - The Slack webhooks CI deploys with: the secrets
 *   `DURABLEHOOKS_SLACK_WEBHOOK_URL` and, optionally,
 *   `DURABLEHOOKS_SLACK_ALERTS_WEBHOOK_URL` on `production`, from the
 *   variables of the same names in the shell (`SlackInputs`), checked first.
 *   Both are optional: one given is set, one not given is removed, so the
 *   run says the whole of it, and running the bootstrap without them turns
 *   Slack off at the next deploy. They are the only resources that are not
 *   protected (below), since removing them is what leaving them out asks.
 *
 * Its state is in Cloudflare's state store, as `prod`'s is, so it is not
 * tied to one laptop: `bun alchemy state bootstrap --backend cloudflare` is
 * the one thing to run before it, and it also makes the account's Secrets
 * Store, which the list is put in. The list's store is looked up by the
 * name the Workers look it up by, and the secret's name is theirs too
 * (`OperatorListSecretName`), so the two stacks cannot drift apart.
 *
 * Every other resource is protected: a plan that would delete or replace one,
 * `alchemy destroy` included, stops before anything is applied. Deleting
 * any of them would stop the service or its deploys. The secret was made
 * by hand before this stack existed, so it is adopted, whoever made it:
 * Cloudflare keeps no owner on a secret, and a secret of that name in that
 * store is the list. GitHub's environment and secrets need no adopting:
 * GitHub's API creates or replaces them alike. The token cannot be
 * adopted, as Cloudflare never shows an existing token's value again, so
 * the first run makes a new one and the token made by hand is revoked by
 * hand after it.
 *
 * It is a package of its own, which nothing imports, so the GitHub
 * provider is installed only here: installed at the root, it would be one
 * of the providers `alchemy provider check-env` checks before CI deploys,
 * and CI holds no GitHub token for it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import {
  secretName,
  storeName,
} from "@durablehooks/secrets-store/OperatorListSecretName";
import { OperatorListValue } from "@durablehooks/tenancy/domain/OperatorListValue";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Alchemy from "alchemy";
import {
  Config,
  ConfigProvider,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { ciDeployPolicies } from "./src/CiDeployToken.ts";
import * as SlackInputs from "./src/SlackInputs.ts";

/** The one stage, as `bun run bootstrap` names it. */
const stage = "prod";

/** Where CI deploys from. */
const repository = { owner: "durablehooks", repository: "durablehooks" };

/** How to run it, for every message that stops it. */
const usage = `${secretName}=you@example.com,them@example.com bun run bootstrap`;

/** How to run it with Slack. */
const usageWithSlack = `${SlackInputs.urlName}=https://hooks.slack.com/services/... ${usage}`;

/** The workspace root, where Bun looks for `.env` files. */
const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * The `.env` files at the root that set a variable. Bun loads them into the
 * environment before any code runs, `bun run` included, so the variable
 * alone cannot say it was typed in the shell: a local file left with a
 * development list, or a development channel's webhook, would otherwise be
 * written over the real one.
 */
const filesSetting = (variable: string): ReadonlyArray<string> => {
  const sets = new RegExp(`^\\s*(export\\s+)?${variable}\\s*=`, "m");
  return readdirSync(root)
    .filter((name) => name === ".env" || name.startsWith(".env."))
    .filter((name) => sets.test(readFileSync(join(root, name), "utf8")));
};

/** A variable from the shell, read past Alchemy's own configuration. */
const fromShell = (variable: string) =>
  Effect.gen(function* () {
    return yield* Config.String(variable).pipe(Config.withDefault(""));
  }).pipe(
    Effect.provideServiceEffect(
      ConfigProvider.ConfigProvider,
      Effect.sync(() => ConfigProvider.fromEnv()),
    ),
    Effect.orDie,
  );

/** Stops the run if a `.env` file sets the variable. */
const notFromAFile = (variable: string, howToRun: string) =>
  Effect.gen(function* () {
    const files = filesSetting(variable);
    if (files.length > 0) {
      return yield* Effect.die(
        new Error(
          [
            `${files.join(", ")} at the workspace root sets ${variable}, and Bun loads it into every command, so it could have come from it instead of your shell.`,
            `Remove ${variable} from it, and run the bootstrap again:`,
            `  ${howToRun}`,
            "Nothing was changed.",
          ].join("\n"),
        ),
      );
    }
  });

/**
 * The operators' list, from the environment of the process running the
 * bootstrap, never from a file: a `.env` that sets it stops the run, and
 * it is read past Alchemy's own configuration, which would also read one.
 * Checked, and written in the form the Workers compare it in.
 */
const operators = Effect.gen(function* () {
  yield* notFromAFile(secretName, usage);
  const text = yield* fromShell(secretName);
  const decoded = Schema.decodeUnknownResult(OperatorListValue)(text);
  if (Result.isFailure(decoded)) {
    const { message } = decoded.failure;
    return yield* Effect.die(
      new Error(
        [
          `${secretName} must be the control plane's operators, their addresses separated by commas. It was refused:`,
          `  ${message.replaceAll("\n", "\n  ")}`,
          // A bad entry is named by its place in the list, from 0.
          ...(message.includes("at [")
            ? ["(The list's entries are counted from 0.)"]
            : []),
          "Give every operator's address, and run the bootstrap again:",
          `  ${usage}`,
          "Nothing was changed.",
        ].join("\n"),
      ),
    );
  }
  return Redacted.make(Schema.encodeSync(OperatorListValue)(decoded.success));
});

/**
 * The Slack webhooks, from the shell and never from a file, as the list is,
 * and checked (`SlackInputs`). Neither is no Slack.
 */
const slack = Effect.gen(function* () {
  yield* notFromAFile(SlackInputs.urlName, usageWithSlack);
  yield* notFromAFile(SlackInputs.alertsUrlName, usageWithSlack);
  const decoded = SlackInputs.decode({
    url: yield* fromShell(SlackInputs.urlName),
    alertsUrl: yield* fromShell(SlackInputs.alertsUrlName),
  });
  if (Result.isFailure(decoded)) {
    return yield* Effect.die(
      new Error(
        [
          decoded.failure,
          "Give the channel's incoming webhook, or leave both unset for no Slack, and run the bootstrap again:",
          `  ${usageWithSlack}`,
          "Nothing was changed.",
        ].join("\n"),
      ),
    );
  }
  return decoded.success;
});

export default Alchemy.Stack(
  "DurablehooksBootstrap",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), GitHub.providers()),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    if (
      (yield* Alchemy.Stage) !== stage ||
      (yield* Alchemy.AlchemyContext).dev
    ) {
      return yield* Effect.die(
        new Error(
          `The bootstrap has one stage, ${stage}, on the account itself. Run it as \`${usage}\`.`,
        ),
      );
    }
    const list = yield* operators;
    const webhooks = yield* slack;
    const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;

    yield* Cloudflare.SecretsStore.Secret("OperatorList", {
      store: Cloudflare.SecretsStore.Store.lookup({ name: storeName }),
      name: secretName,
      value: list,
      scopes: ["workers"],
      comment:
        "Who may use the control plane. Set by the bootstrap stack (bun run bootstrap): change it there, not here.",
    }).pipe(Alchemy.AdoptPolicy.adopt(true));

    const token = yield* Cloudflare.ApiToken.AccountApiToken("CiDeployToken", {
      name: "durablehooks-ci-deploy",
      accountId,
      policies: ciDeployPolicies(accountId),
    });

    const production = yield* GitHub.Environment("Production", {
      ...repository,
      name: "production",
      deploymentBranchPolicy: { customBranchPolicies: ["main"] },
    });
    yield* GitHub.Secret("CloudflareApiToken", {
      ...repository,
      environment: production,
      name: "CLOUDFLARE_API_TOKEN",
      value: token.value,
    });
    yield* GitHub.Secret("CloudflareAccountId", {
      ...repository,
      environment: production,
      name: "CLOUDFLARE_ACCOUNT_ID",
      value: Redacted.make(accountId),
    });

    // Set when given, and removed when not: a resource left out of a run is
    // deleted, which is why these two are not protected.
    const slackSecrets = [
      ["SlackWebhookUrl", SlackInputs.urlName, webhooks.url],
      ["SlackAlertsWebhookUrl", SlackInputs.alertsUrlName, webhooks.alertsUrl],
    ] as const;
    for (const [id, name, value] of slackSecrets) {
      if (Option.isSome(value)) {
        yield* GitHub.Secret(id, {
          ...repository,
          environment: production,
          name,
          value: value.value,
        }).pipe(Alchemy.RemovalPolicy.destroy());
      }
    }

    return {
      ciToken: token.name,
      environment: production.htmlUrl,
      slack: Option.isSome(webhooks.url)
        ? Option.isSome(webhooks.alertsUrl)
          ? "set, with alerts apart"
          : "set"
        : "not set: notices are not posted",
    };
  }).pipe(Alchemy.RemovalPolicy.protect()),
);
