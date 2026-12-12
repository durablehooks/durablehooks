/**
 * The bootstrap stack: what the Durablehooks stack (`alchemy.run.ts`) is
 * deployed into, and cannot make for itself, kept as code. Whoever runs
 * the service runs it from a laptop, never CI, with `bun run bootstrap`,
 * which names the `durablehooks` profile itself: the default profile is
 * someone's own account.
 *
 * It owns:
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
 * - The keys every environment's secrets are encrypted with, one per line
 *   of the keyring (`SecretsKeyring`): each a secret in the same store
 *   (`DURABLEHOOKS_SECRETS_KEY`, `DURABLEHOOKS_SECRETS_KEY_2`, ...), which
 *   the environment Worker looks up and reads (`SecretsKeySecret`). Each
 *   is 32 random bytes the run that first sees its line generates and this
 *   stack's state keeps (`SecretsKey`, `KeptKey`): no later run changes
 *   it, and a run that would replace it stops. A key can be given back
 *   from its offline copy, checked by its fingerprint first (`Restore`):
 *   the only way a key is ever given to this stack. `bun run
 *   bootstrap:key` prints the offline copy (`key.ts`).
 * - CI's Cloudflare token, an account token with exactly what a deploy of
 *   `prod` needs (`CiDeployToken`): the account's groups on the account,
 *   and on the service's zone (`Domain`) what the Workers' custom domains
 *   need. Cloudflare shows its value once, when it is made; Alchemy keeps
 *   it in this stack's state and gives it to GitHub, and nobody sees it.
 * - The subdomain account mail is sent from, `mail.durablehooks.com`, set
 *   up for Cloudflare Email Sending on the service's zone, which makes its
 *   DNS records itself (DKIM, SPF, the return path). The deploy sends from
 *   an address on it (`DURABLEHOOKS_MAIL_FROM` in `deploy.yml`). Previews
 *   are off: account mail carries sign-in codes, and with them on
 *   Cloudflare keeps a copy of each message for seven days.
 * - The GitHub environment `production`, which only `main` may deploy
 *   from, and its secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
 * - The Polar meters, products, webhook and deploy settings when both
 *   tokens are supplied. Omitting both leaves billing alone.
 * - The Slack app's bot token CI deploys with, the secret
 *   `DURABLEHOOKS_SLACK_BOT_TOKEN` on `production`, from the variable of
 *   the same name in the shell (`SlackInputs`), checked first. Optional:
 *   given, it is set; not given, it is removed, so the run says the whole
 *   of it, and running the bootstrap without it turns Slack off at the
 *   next deploy. It is not protected (below), since removing it is what
 *   leaving it out asks. Which channels notices go to is not here:
 *   operators choose them in the control plane.
 *
 * The zone itself is not made here: the domain was moved into the account
 * by hand, and the run stops, before anything is planned, if its zone is
 * not in the account.
 *
 * Its state is in Cloudflare's state store, as `prod`'s is, so it is not
 * tied to one laptop: `bun alchemy state bootstrap --backend cloudflare` is
 * the one thing to run before it, and it also makes the account's Secrets
 * Store, which the list is put in. The list's store is looked up by the
 * name the Workers look it up by, and the secret's name is theirs too
 * (`OperatorListSecretName`), so the two stacks cannot drift apart.
 *
 * Polar's three GitHub settings are retained on omission. The binding to
 * the organization and products stays protected in state.
 * Every other resource is protected: a plan that would delete or replace one,
 * `alchemy destroy` included, stops before anything is applied. Deleting
 * any of them would stop the service or its deploys. The operators' list
 * was made by hand before this stack existed, so it is adopted, whoever
 * made it: Cloudflare keeps no owner on a secret, and a secret of that name
 * in that store is the list. The secrets key is the opposite, never
 * adopted: a key this stack did not make is one whose value it does not
 * hold, and writing its own over it would lose every stored secret.
 * GitHub's environment and secrets need no adopting: GitHub's API creates
 * or replaces them alike. The token cannot be
 * adopted, as Cloudflare never shows an existing token's value again, so
 * the first run makes a new one and the token made by hand is revoked by
 * hand after it. A key of a `retiring` line of the keyring is not
 * protected either, so that a later run may delete it.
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
import { keyring } from "@durablehooks/secrets-store/SecretsKeyring";
import { OperatorListValue } from "@durablehooks/tenancy/domain/OperatorListValue";
import { fileURLToPath } from "node:url";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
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
import { domain, sendingSubdomain } from "./src/Domain.ts";
import { filesSetting } from "./src/EnvFiles.ts";
import { KeptKeyProvider } from "./src/KeptKey.ts";
import { PolarBilling, PolarBillingProvider } from "./src/PolarBilling.ts";
import * as Polar from "./src/PolarCatalog.ts";
import { anyRestoreVariable, restoresFrom } from "./src/Restore.ts";
import { secretsKeys } from "./src/SecretsKey.ts";
import * as SlackInputs from "./src/SlackInputs.ts";

/** The one stage, as `bun run bootstrap` names it. */
const stage = "prod";

/** Where CI deploys from. */
const repository = { owner: "durablehooks", repository: "durablehooks" };

/** How to run it, for every message that stops it. */
const usage = `${secretName}=you@example.com,them@example.com bun run bootstrap`;

/** How to run it with Slack. */
const usageWithSlack = `${SlackInputs.tokenName}=xoxb-... ${usage}`;

/** The workspace root, where Bun looks for `.env` files. */
const root = fileURLToPath(new URL("..", import.meta.url));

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
    const files = filesSetting(root, new RegExp(`^${variable}$`));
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
 * The Slack app's token, from the shell and never from a file, as the
 * list is, and checked (`SlackInputs`). None is no Slack.
 */
const slack = Effect.gen(function* () {
  yield* notFromAFile(SlackInputs.tokenName, usageWithSlack);
  const decoded = SlackInputs.decode({
    token: yield* fromShell(SlackInputs.tokenName),
  });
  if (Result.isFailure(decoded)) {
    return yield* Effect.die(
      new Error(
        [
          decoded.failure,
          "Give the app's bot token, or leave it unset for no Slack, and run the bootstrap again:",
          `  ${usageWithSlack}`,
          "Nothing was changed.",
        ].join("\n"),
      ),
    );
  }
  return decoded.success;
});

const polarTokens = Effect.gen(function* () {
  const { setupToken, accessToken } = Polar;
  yield* notFromAFile(setupToken, usage);
  yield* notFromAFile(accessToken, usage);
  return yield* Polar.credentials(
    yield* fromShell(setupToken),
    yield* fromShell(accessToken),
  );
});

/**
 * The service's zone, which must already be in the account: the domain is
 * moved into it by hand, and nothing here makes or adopts the zone.
 */
const zoneOf = (accountId: string) =>
  Effect.gen(function* () {
    const zone = yield* Cloudflare.Zone.findZoneByName({
      accountId,
      name: domain,
    }).pipe(Effect.orDie);
    if (zone === undefined) {
      return yield* Effect.die(
        new Error(
          [
            `The zone ${domain} is not in this Cloudflare account. The service is served at it and sends its mail from it, so it must be in the account before the bootstrap runs.`,
            "Add the domain to the account (or move it in), and run the bootstrap again. Nothing was changed.",
          ].join("\n"),
        ),
      );
    }
    return zone.id;
  });

/**
 * The secrets keys to restore, from the environment of the process running
 * the bootstrap, never from a file: a `.env` that sets any variable of a
 * restore stops the run, as one that sets the list does. Each is checked
 * against its fingerprint before anything is planned (`Restore`).
 */
const restores = Effect.gen(function* () {
  const files = filesSetting(root, anyRestoreVariable);
  if (files.length > 0) {
    return yield* Effect.die(
      new Error(
        [
          `${files.join(", ")} at the workspace root sets a key to restore, and Bun loads it into every command: a key belongs in a password manager, never in a file.`,
          "Remove it, and give the key in the shell the bootstrap runs in. Nothing was changed.",
        ].join("\n"),
      ),
    );
  }
  return yield* restoresFrom(process.env, keyring);
});

export default Alchemy.Stack(
  "DurablehooksBootstrap",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      GitHub.providers(),
      KeptKeyProvider(),
      PolarBillingProvider(polarTokens),
    ),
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
    const app = yield* slack;
    const restoring = yield* restores;
    const tokens = yield* polarTokens.pipe(Effect.orDie);
    const plan = tokens
      ? yield* Polar.inspect(tokens).pipe(Effect.orDie)
      : undefined;
    const billing = yield* PolarBilling("PolarBilling", {
      organization: plan?.organization ?? "",
      missing: plan?.missing ?? [],
    });
    const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;
    const zoneId = yield* zoneOf(accountId);

    yield* Cloudflare.SecretsStore.Secret("OperatorList", {
      store: Cloudflare.SecretsStore.Store.lookup({ name: storeName }),
      name: secretName,
      value: list,
      scopes: ["workers"],
      comment:
        "Who may use the control plane. Set by the bootstrap stack (bun run bootstrap): change it there, not here.",
    }).pipe(Alchemy.AdoptPolicy.adopt(true));

    yield* secretsKeys(keyring, restoring);

    const token = yield* Cloudflare.ApiToken.AccountApiToken("CiDeployToken", {
      name: "durablehooks-ci-deploy",
      accountId,
      policies: ciDeployPolicies(accountId, zoneId),
    });

    // Adopted if it was set up by hand: a sending subdomain holds nothing a
    // run could lose, and its name on the zone is its identity.
    const mail = yield* Cloudflare.Email.SendingSubdomain(
      "MailSendingSubdomain",
      { zoneId, name: sendingSubdomain, previewEnabled: false },
    ).pipe(Alchemy.AdoptPolicy.adopt(true));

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

    // A routine operators or Slack change needs no Polar credentials.
    // Retain the settings in GitHub when this run omits them.
    if (plan) {
      const target = { ...repository, environment: production };
      yield* GitHub.Variable("PolarCatalog", {
        ...target,
        name: "DURABLEHOOKS_POLAR_CATALOG",
        value: billing.catalog,
      }).pipe(Alchemy.RemovalPolicy.retain(), Alchemy.AdoptPolicy.adopt(true));
      yield* GitHub.Secret("PolarAccessToken", {
        ...target,
        name: Polar.accessToken,
        value: billing.access,
      }).pipe(Alchemy.RemovalPolicy.retain(), Alchemy.AdoptPolicy.adopt(true));
      yield* GitHub.Secret("PolarWebhookSecret", {
        ...target,
        name: "DURABLEHOOKS_POLAR_WEBHOOK_SECRET",
        value: billing.signing,
      }).pipe(Alchemy.RemovalPolicy.retain(), Alchemy.AdoptPolicy.adopt(true));
    }

    // Set when given, and removed when not: a resource left out of a run is
    // deleted, which is why it is not protected. The channels are not
    // here: operators choose them in the control plane. The two variables
    // that once named them are gone from this stack, so a run deletes them
    // if an earlier one made them.
    if (Option.isSome(app.token)) {
      yield* GitHub.Secret("SlackBotToken", {
        ...repository,
        environment: production,
        name: SlackInputs.tokenName,
        value: app.token.value,
      }).pipe(Alchemy.RemovalPolicy.destroy());
    }

    return {
      ciToken: token.name,
      polar: plan
        ? "catalog and webhook checked, activation unchanged"
        : "unchanged",
      mail: mail.enabled.pipe(
        Output.map((enabled) =>
          enabled
            ? `sending from ${sendingSubdomain}`
            : `${sendingSubdomain} is not enabled yet: its DNS records have not validated, and mail will not send until they do`,
        ),
      ),
      environment: production.htmlUrl,
      slack: Option.isSome(app.token)
        ? "set: choose its channels in the control plane, under Settings"
        : "not set: notices are not posted",
    };
  }).pipe(Alchemy.RemovalPolicy.protect()),
);
