/**
 * The integration layer's lanes: which files share a stack, and what that
 * stack is deployed with. This table is the one place that says either.
 *
 * A lane is one `bun test` process (`run.ts` starts them all at once),
 * with a stage, ports and a stack of its own: the stack is deployed when
 * its first file asks for it (`Stack.make`) and destroyed when the lane's
 * last file ends (`preload.ts`), so the files of a lane, which run one
 * after another, share one deploy. A stack is a few seconds to deploy
 * locally and half a minute on CI, which is why files share one wherever
 * nothing they prove needs a stack to itself.
 *
 * What a lane's files cannot share is why there are several:
 *
 * - `open` is sign-in off, `hosted` sign-in on without mail, `mail` with
 *   it: settings the stack reads when it is deployed. `signup-open` is
 *   mail with sign-up open to anyone, which would let in every stranger
 *   another file sees refused.
 * - `notices` hears every notice its stack makes, in a stand-in for Slack,
 *   so nothing else may make one there; `canary` is the only stack that
 *   reads a canary (a stand-in the file starts).
 * - `destinations` refuses addresses on this machine, which every other
 *   file's receivers are; `secrets-key` deploys its stack again with other
 *   keyrings, and walks every environment there is; `usage-object` is a
 *   stack of its own making, with a probe in the meter's place.
 * - `billing` holds its workspaces to Free with an allowance of five, which
 *   would refuse every other file's webhooks and its third environment.
 * - `local-d1` deploys nothing.
 *
 * A setting that differs between the files of a lane (who may sign up, who
 * is an operator) is the union of theirs. So every file's people are its
 * own: an address of the file's (`person`), or one written for the file
 * alone, never one another file in the lane uses, and a file names the
 * addresses it counts on to `Stack.make`, which fails if the lane does not
 * have them.
 */

/** A lane: its files, by name, and the settings its stack is deployed with. */
export interface Lane {
  readonly files: ReadonlyArray<string>;
  readonly settings: Readonly<Record<string, string>>;
  /** `ObjectProbe` beside the Workers (`Stack.probe`). */
  readonly probe?: boolean;
}

/**
 * This run's: set by `run.ts` for every lane alike, or here for a lane run
 * on its own. Mail is written to one folder whatever the stage, so an
 * address no other run used is what keeps this run's mail apart.
 */
const run = (process.env["DURABLEHOOKS_TEST_RUN"] ??= crypto
  .randomUUID()
  .slice(0, 8));

/**
 * One of a file's people, by what they do in it: an address no other
 * file, and no other run, uses.
 */
export const person = (file: string, who: string): string =>
  `${who}-${run}@${file}.example.test`;

const list = (...addresses: ReadonlyArray<string>) => addresses.join(", ");

/**
 * What every lane's stack is deployed with unless its lane says otherwise:
 * built as a deploy builds it, whatever the shell says; delivered to any
 * address, unlike a deploy, since every file's receivers are on
 * `localhost`; and every wait near zero: a queue's batch handed over at
 * once, two retries 20 ms apart, usage reported every 50 ms, `dh login`
 * told at once, and a code mailed to an address however soon after the
 * last. Timing rules are proven in unit tests with a test clock; a stack
 * under test proves only the wiring, by waiting for what happens, never
 * for the clock (`alchemy.run.ts` refuses each on a deployed stage).
 */
export const defaults: Readonly<Record<string, string>> = {
  DURABLEHOOKS_DEVTOOLS: "false",
  DURABLEHOOKS_DESTINATIONS: "any",
  DURABLEHOOKS_QUEUE_BATCH_WAIT: "0 millis",
  DURABLEHOOKS_RETRY_SECONDS: "0.02,0.02",
  DURABLEHOOKS_USAGE_FLUSH_SECONDS: "0.05",
  DURABLEHOOKS_DEVICE_POLL_SECONDS: "0",
  DURABLEHOOKS_CODE_MAIL_INTERVAL: "0 millis",
};

/**
 * Settings a lane has only if it says so: unset for every other lane,
 * whatever the shell running the tests has set.
 */
export const owned: ReadonlyArray<string> = [
  "DURABLEHOOKS_AUTH",
  "DURABLEHOOKS_POSTHOG_KEY",
  "DURABLEHOOKS_POSTHOG_HOST",
  "DURABLEHOOKS_POSTHOG_SERVER_KEY",
  "DURABLEHOOKS_MCP_DOGFOOD_ENVIRONMENTS",
  "DURABLEHOOKS_MCP_PROBE_ENVIRONMENTS",
  "DURABLEHOOKS_MAIL_FROM",
  "DURABLEHOOKS_SIGNUP_ALLOWLIST",
  "DURABLEHOOKS_SIGNUP_OPEN",
  "DURABLEHOOKS_OPERATORS",
  "DURABLEHOOKS_SECRETS_KEYRING",
  "DURABLEHOOKS_CANARY_URL",
  "DURABLEHOOKS_CANARY_TOKEN",
  "DURABLEHOOKS_SLACK_BOT_TOKEN",
  "DURABLEHOOKS_SLACK_API_URL",
  "DURABLEHOOKS_DOMAIN",
  "DURABLEHOOKS_RETENTION_DAYS",
  "DURABLEHOOKS_BILLING",
  "DURABLEHOOKS_POLAR_ACCESS_TOKEN",
  "DURABLEHOOKS_POLAR_WEBHOOK_SECRET",
  "DURABLEHOOKS_POLAR_CATALOG",
  "DURABLEHOOKS_POLAR_SANDBOX",
  "DURABLEHOOKS_POLAR_SIMULATOR",
  "DURABLEHOOKS_FREE_ALLOWANCE",
];

const passkeys = ["owner", "other", "disabled", "removes", "tenant"];
const accountsMail = [
  "confirms",
  "guesses",
  "tries",
  "taken",
  "chooses",
  "waits",
  "resends",
  "resets",
  "limited",
  "passkey",
];
const invitationOwners = [
  "owner-joins",
  "owner-guessed",
  "stranger",
  "owner-roles",
  "owner-ends",
  "owner-revokes",
  "owner-limited",
  "owner-client",
];

export const lanes = {
  open: {
    files: [
      "deliver.test.ts",
      "receive.test.ts",
      "relay.test.ts",
      "signatures.test.ts",
    ],
    probe: true,
    settings: {
      DURABLEHOOKS_AUTH: "false",
      // Kept a month: nothing a file stores is that old, so nothing is
      // pruned, and `receive.test.ts` sees the setting reach the object.
      DURABLEHOOKS_RETENTION_DAYS: "30",
    },
  },
  analytics: {
    files: ["analytics.test.ts"],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      DURABLEHOOKS_SIGNUP_ALLOWLIST: "owner@analytics.example.test",
      DURABLEHOOKS_OPERATORS: "operator@analytics.example.test",
      DURABLEHOOKS_POSTHOG_SERVER_KEY: "phc_local_test",
    },
  },
  hosted: {
    files: [
      "hosted.test.ts",
      "mcp.test.ts",
      "admin.test.ts",
      "admin-tenants.test.ts",
      "admin-environments.test.ts",
      "passkeys.test.ts",
      "usage.test.ts",
    ],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      // `admin.test.ts`'s two first, as a person might write them: the
      // list is read trimmed and in lower case, in its order.
      DURABLEHOOKS_OPERATORS: ` Operator@Example.test , founder@example.test, ${list(
        "operator@admin-tenants.example.test",
        "operator@admin-environments.example.test",
        "operator@usage.example.test",
        person("passkeys", "operator"),
      )}`,
      DURABLEHOOKS_SIGNUP_ALLOWLIST: list(
        // `admin.test.ts`
        "tenant@example.test",
        // `admin-tenants.test.ts`'s operator, shown as configured
        "operator@admin-tenants.example.test",
        // `hosted.test.ts`, written in any case
        person("mcp", "owner"),
        person("mcp", "reader"),
        "Owner@Example.com",
        "Newcomer@Example.com",
        "Teammate@Example.com",
        "closure@example.com",
        ...passkeys.map((who) => person("passkeys", who)),
      ),
    },
  },
  mail: {
    files: ["accounts-mail.test.ts", "invitations.test.ts", "alerts.test.ts"],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      DURABLEHOOKS_MAIL_FROM: "noreply@mail.example.test",
      // The minute between two codes to an address, as deployed:
      // `accounts-mail.test.ts` sees the stack keep it. No other file of
      // the lane mails one address two codes.
      DURABLEHOOKS_CODE_MAIL_INTERVAL: "1 minute",
      DURABLEHOOKS_OPERATORS: person("invitations", "operator"),
      DURABLEHOOKS_SIGNUP_ALLOWLIST: list(
        ...accountsMail.map((who) => person("accounts-mail", who)),
        ...invitationOwners.map((who) => person("invitations", who)),
        person("alerts", "owner"),
      ),
    },
  },
  "signup-open": {
    files: ["signup-open.test.ts"],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      // Open sign-up needs mail: the stack refuses it without.
      DURABLEHOOKS_MAIL_FROM: "noreply@mail.example.test",
      DURABLEHOOKS_SIGNUP_OPEN: "true",
      DURABLEHOOKS_OPERATORS: person("signup-open", "operator"),
    },
  },
  notices: {
    files: ["notices.test.ts"],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      DURABLEHOOKS_SIGNUP_ALLOWLIST:
        "ada@example.test, babbage@example.test, hopper@example.test, noether@example.test, lovelace@example.test",
      DURABLEHOOKS_OPERATORS: "operator@example.test, chooser@example.test",
    },
  },
  canary: {
    files: ["admin-canary.test.ts"],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      DURABLEHOOKS_SIGNUP_ALLOWLIST: "tenant@example.test",
      DURABLEHOOKS_OPERATORS: "operator@example.test",
    },
  },
  destinations: {
    files: ["destinations.test.ts"],
    probe: true,
    settings: {
      DURABLEHOOKS_AUTH: "false",
      DURABLEHOOKS_DESTINATIONS: "public",
    },
  },
  "secrets-key": {
    files: ["secrets-key.test.ts"],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      DURABLEHOOKS_OPERATORS: "operator@example.test",
      DURABLEHOOKS_SIGNUP_ALLOWLIST: person("secrets-key", "tenant"),
      // Deployed again with others, inside its tests (`Stack.redeploy`).
      DURABLEHOOKS_SECRETS_KEYRING: "1:sealing",
    },
  },
  // A test directory can hold a socket lookup across a real purge.
  "socket-access": {
    files: ["socket-access.test.ts"],
    settings: { DURABLEHOOKS_AUTH: "true" },
  },
  "usage-object": {
    files: ["usage-object.test.ts"],
    settings: {
      // The probe calls objects by their identifiers.
      DURABLEHOOKS_AUTH: "false",
    },
  },
  billing: {
    files: ["billing.test.ts"],
    settings: {
      DURABLEHOOKS_AUTH: "true",
      // Invitations need mail, and every account confirms its address.
      DURABLEHOOKS_MAIL_FROM: "noreply@mail.example.test",
      DURABLEHOOKS_BILLING: "true",
      DURABLEHOOKS_POLAR_ACCESS_TOKEN: "test-token",
      DURABLEHOOKS_POLAR_WEBHOOK_SECRET:
        "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
      DURABLEHOOKS_POLAR_CATALOG: JSON.stringify({
        organization: "organization",
        products: { pro: "prod-pro", scale: "prod-scale" },
        events: {
          pro: "durablehooks_pro_overage",
          scale: "durablehooks_scale_overage",
        },
      }),
      DURABLEHOOKS_OPERATORS: list(
        person("billing", "operator"),
        person("billing", "subscriber"),
      ),
      // So 110% of it is the sixth billable delivery.
      DURABLEHOOKS_FREE_ALLOWANCE: "5",
      DURABLEHOOKS_SIGNUP_ALLOWLIST: list(
        ...[
          "owner",
          "buyer",
          "subscriber",
          "operator",
          "limited",
          "filled",
        ].map((who) => person("billing", who)),
      ),
    },
  },
  "local-d1": {
    files: ["local-d1.test.ts", "product-analytics.test.ts"],
    settings: {},
  },
} satisfies Record<string, Lane>;

export type LaneName = keyof typeof lanes;

export const names = Object.keys(lanes) as ReadonlyArray<LaneName>;

/** The lane a file is in, by its path or name, or undefined. */
export const laneOf = (path: string): LaneName | undefined => {
  const file = path.replaceAll("\\", "/").split("/").pop() ?? path;
  return names.find((name) =>
    (lanes[name].files as ReadonlyArray<string>).includes(file),
  );
};

/** Every setting a lane's stack is deployed with, the defaults included. */
export const settingsOf = (
  name: LaneName,
): Readonly<Record<string, string>> => ({
  ...defaults,
  ...lanes[name].settings,
});

/** The stage a lane deploys to: its own, so lanes run side by side. */
export const stageOf = (base: string, name: LaneName): string =>
  `${base}_${name.replaceAll("-", "_")}`;

/**
 * The stage every lane's is made from: set by `run.ts` for every lane,
 * and by the preload in a lane run by hand, so a process a lane starts
 * that reads it again makes the lane's stage again, not one with the
 * lane's name twice.
 */
export const baseStageSetting = "DURABLEHOOKS_TEST_BASE_STAGE";

/**
 * The base of every lane's stage: `baseStageSetting`, else `fallback`,
 * Alchemy's default (`ALCHEMY_TEST_STAGE` from the shell, else the
 * user's). Never `ALCHEMY_TEST_STAGE` as a lane set it, which is the
 * lane's own.
 */
export const baseStageOf = (
  env: Readonly<Record<string, string | undefined>>,
  fallback: string,
): string => {
  const set = env[baseStageSetting];
  return set === undefined || set === "" ? fallback : set;
};

/** The lane this process runs, as the preload chose it. */
export const current = (): LaneName => {
  const name = process.env["DURABLEHOOKS_TEST_LANE"];
  if (name === undefined || !(name in lanes)) {
    throw new Error(
      "No integration lane is set: run the layer with `bun run test:integration`.",
    );
  }
  return name as LaneName;
};

/**
 * What the lane's stack does once its files have run: set by `Stack.ts`
 * when it deploys, run by the preload when the lane ends.
 */
let closer: (() => Promise<void>) | undefined;

export const onClose = (close: () => Promise<void>): void => {
  closer = close;
};

export const close = async (): Promise<void> => {
  const ending = closer;
  closer = undefined;
  if (ending !== undefined) await ending();
};
