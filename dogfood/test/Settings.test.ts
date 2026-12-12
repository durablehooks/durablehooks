/** The pilot uses a dedicated credential. Even when a developer has
 * exported it locally, the Slack simulator receives only a dummy token. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Exit, Redacted } from "effect";
import { read } from "../src/Settings.ts";

const config = {
  DOGFOOD_SLACK_BOT_TOKEN: "xoxb-dedicated",
  DOGFOOD_SLACK_CHANNEL: "C0123456789",
  DOGFOOD_GITHUB_REPOSITORY: "acme/widgets",
  DOGFOOD_ENVIRONMENT_ID: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  DOGFOOD_SIGNING_SECRET: "whsec_" + Buffer.alloc(32, 1).toString("base64"),
  DURABLEHOOKS_SLACK_BOT_TOKEN: "xoxb-operator",
};
const settings = (overrides: Record<string, string>) =>
  read.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({ ...config, ...overrides }),
    ),
  );

it.effect("the pilot credential goes only to Slack", () =>
  Effect.gen(function* () {
    const live = yield* settings({});
    expect(live.slack.apiUrl.origin).toBe("https://slack.com");
    expect(
      Redacted.value(live.slack.token) === config.DOGFOOD_SLACK_BOT_TOKEN,
    ).toBe(true);
    const dev = yield* settings({
      DOGFOOD_SLACK_API_URL: "http://127.0.0.1:4721",
    });
    expect(Redacted.value(dev.slack.token) === "xoxb-local").toBe(true);
    for (const bad of [
      { DOGFOOD_SLACK_API_URL: "https://example.org" },
      { DOGFOOD_SLACK_API_URL: " " },
      { DOGFOOD_SLACK_BOT_TOKEN: "" },
      { DOGFOOD_SLACK_BOT_TOKEN: "xoxp-personal" },
      { DOGFOOD_SIGNING_SECRET: "whsec_dG9vc2hvcnQ=" },
      { DOGFOOD_GITHUB_REPOSITORY: "bad/.." },
      { DOGFOOD_SLACK_CHANNEL: "@here" },
      { DOGFOOD_ENVIRONMENT_ID: "../bad" },
    ]) {
      const exit = yield* Effect.exit(settings(bad));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).not.toContain(config.DOGFOOD_SIGNING_SECRET);
      expect(String(exit)).not.toContain(config.DOGFOOD_SLACK_BOT_TOKEN);
    }
  }),
);
