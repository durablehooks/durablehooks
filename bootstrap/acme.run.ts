/**
 * Acme's bootstrap: what Acme, the canary (`acme/`), is deployed with and
 * cannot make for itself, kept as code beside the service's own bootstrap
 * (`bootstrap.run.ts`), and run the same way: by hand, from a laptop, never
 * by CI, with `bun run bootstrap:acme`.
 *
 * Acme is a customer of the hosted service, deployed into a **different
 * Cloudflare account** from the service's, so this stack is run with the
 * Alchemy profile signed in to that account (`default`, someone's own),
 * never with the `durablehooks` profile. Its state is in that account's
 * state store (`bun alchemy state bootstrap --backend cloudflare` once,
 * with the same profile), so it is not tied to one laptop.
 *
 * It owns:
 *
 * - The token Acme's CI deploys with: an account token in Acme's account
 *   with exactly what a deploy of Acme needs (`AcmeCiToken`). Cloudflare
 *   shows its value once; Alchemy keeps it in this stack's state and gives
 *   it to GitHub, and nobody sees it.
 * - The report token: a random secret, made here and kept in this stack's
 *   state. Acme serves its report to whoever holds it, and the service's
 *   admin Worker reads the report with it, so both are given the same one.
 * - The GitHub environment `acme`, which only `main` may deploy from, and
 *   everything `.github/workflows/acme.yml` reads from it: the Cloudflare
 *   token and account, the report token, and what Acme is a customer of
 *   (the service's API, its environment, a key of that environment).
 * - On the `production` environment, which the service's own bootstrap
 *   owns, the two settings its deploy reads to show Acme's report in the
 *   control plane: `DURABLEHOOKS_CANARY_URL` and
 *   `DURABLEHOOKS_CANARY_TOKEN`. They are set together, here, because the
 *   deploy refuses one without the other.
 *
 * It is told four things in the environment it runs in, and nowhere else
 * (`AcmeSettings`): `ACME_API_URL`, `ACME_ENVIRONMENT_ID` and
 * `ACME_API_KEY`, which come from the hosted service (`dh environments
 * create`, `dh keys create`), and `ACME_URL`, where Acme is served. A key
 * is shown once and Alchemy compares what it is given with what it last
 * wrote, so a later run needs the same four again; give a new key to
 * replace the old one.
 *
 * Every resource is protected: a plan that would delete or replace one,
 * `alchemy destroy` included, stops before anything is applied.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Alchemy from "alchemy";
import {
  Config,
  ConfigProvider,
  Effect,
  Layer,
  Redacted,
  Result,
} from "effect";
import { acmeCiPolicies } from "./src/AcmeCiToken.ts";
import * as AcmeSettings from "./src/AcmeSettings.ts";

/** The one stage, as `bun run bootstrap:acme` names it. */
const stage = "prod";

/** Where CI deploys from. */
const repository = { owner: "durablehooks", repository: "durablehooks" };

/** How to run it, for every message that stops it. */
const usage = [
  `${AcmeSettings.names.apiUrl}=https://api.example.com`,
  `${AcmeSettings.names.environmentId}=env_...`,
  `${AcmeSettings.names.apiKey}=dh_...`,
  `${AcmeSettings.names.acmeUrl}=https://acme.<account>.workers.dev`,
  "bun run bootstrap:acme",
].join(" ");

/**
 * The four settings, from the environment of the process running the
 * bootstrap, read past Alchemy's own configuration, and checked.
 */
const settings = Effect.gen(function* () {
  const given = yield* Effect.gen(function* () {
    const read = (name: string) =>
      Config.String(name).pipe(Config.withDefault(""));
    return {
      apiUrl: yield* read(AcmeSettings.names.apiUrl),
      environmentId: yield* read(AcmeSettings.names.environmentId),
      apiKey: yield* read(AcmeSettings.names.apiKey),
      acmeUrl: yield* read(AcmeSettings.names.acmeUrl),
    };
  }).pipe(
    Effect.provideServiceEffect(
      ConfigProvider.ConfigProvider,
      Effect.sync(() => ConfigProvider.fromEnv()),
    ),
    Effect.orDie,
  );
  const decoded = AcmeSettings.decode(given);
  if (Result.isFailure(decoded)) {
    return yield* Effect.die(
      new Error(
        [
          "Acme's bootstrap needs the service's API, Acme's environment and a key of it, and where Acme is served. What it was given was refused:",
          `  ${decoded.failure.message.replaceAll("\n", "\n  ")}`,
          "Give all four, and run it again:",
          `  ${usage}`,
          "Nothing was changed.",
        ].join("\n"),
      ),
    );
  }
  return decoded.success;
});

export default Alchemy.Stack(
  "AcmeBootstrap",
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
          `Acme's bootstrap has one stage, ${stage}, on Acme's account itself. Run it as \`${usage}\`.`,
        ),
      );
    }
    const given = yield* settings;
    const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;

    const token = yield* Cloudflare.ApiToken.AccountApiToken("AcmeCiToken", {
      name: "acme-ci-deploy",
      accountId,
      policies: acmeCiPolicies(accountId),
    });
    // Read by Acme's report and by the service's admin Worker alike.
    const reportToken = yield* Alchemy.makeRandom("ReportToken");

    const acme = yield* GitHub.Environment("Acme", {
      ...repository,
      name: "acme",
      deploymentBranchPolicy: { customBranchPolicies: ["main"] },
    });
    const inAcme = { ...repository, environment: acme };

    yield* GitHub.Secret("CloudflareApiToken", {
      ...inAcme,
      name: "ACME_CLOUDFLARE_API_TOKEN",
      value: token.value,
    });
    yield* GitHub.Secret("CloudflareAccountId", {
      ...inAcme,
      name: "ACME_CLOUDFLARE_ACCOUNT_ID",
      value: Redacted.make(accountId),
    });
    yield* GitHub.Secret("ReportTokenSecret", {
      ...inAcme,
      name: "ACME_REPORT_TOKEN",
      value: reportToken,
    });
    yield* GitHub.Secret("ApiKey", {
      ...inAcme,
      name: AcmeSettings.names.apiKey,
      value: given.apiKey,
    });
    yield* GitHub.Variable("ApiUrl", {
      ...inAcme,
      name: AcmeSettings.names.apiUrl,
      value: given.apiUrl,
    });
    yield* GitHub.Variable("EnvironmentId", {
      ...inAcme,
      name: AcmeSettings.names.environmentId,
      value: given.environmentId,
    });

    // The service's own deploy reads these two, from the environment its
    // own bootstrap owns: named here, never made or changed.
    yield* GitHub.Variable("CanaryUrl", {
      ...repository,
      environment: "production",
      name: "DURABLEHOOKS_CANARY_URL",
      value: given.acmeUrl,
    });
    yield* GitHub.Secret("CanaryToken", {
      ...repository,
      environment: "production",
      name: "DURABLEHOOKS_CANARY_TOKEN",
      value: reportToken,
    });

    return {
      ciToken: token.name,
      environment: acme.htmlUrl,
      acme: given.acmeUrl,
    };
  }).pipe(Alchemy.RemovalPolicy.protect()),
);
