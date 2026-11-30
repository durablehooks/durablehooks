/**
 * The deployment's Slack: which incoming webhook each channel is posted to
 * (docs/notices.md, "Settings").
 *
 * Two settings, read by the notifier Worker and nowhere else:
 *
 * - `DURABLEHOOKS_SLACK_WEBHOOK_URL`: the webhook for everything.
 * - `DURABLEHOOKS_SLACK_ALERTS_WEBHOOK_URL`: optional, the webhook alerts
 *   go to instead; unset, they go to the first.
 *
 * Neither is no Slack, which is not an error: under `alchemy dev`, in every
 * test that does not ask for Slack, and in a deploy without the setting,
 * the notifier logs what it would have posted and goes on. An empty value
 * is unset, as GitHub passes an unset secret. The alerts webhook alone is
 * refused: alerts would have a place, and everything else none.
 *
 * A webhook's address is its credential: anyone who has it can post to the
 * channel. So it is read as `Redacted`, and no message here ever repeats
 * it. It must be Slack's (`https://hooks.slack.com/...`), so a mistyped
 * value cannot send notices anywhere else; plain `http` is let through
 * only to this machine (`localhost`, `127.0.0.1`), where the tests stand in
 * for Slack. A value that will not do stops the stack when it is planned,
 * with what is wrong, as the canary's settings do (`apps/admin/src/
 * Canary.ts`). The bootstrap stack checks the same rule, without the local
 * exception, before it gives CI a value (`webhookUrlProblem`).
 */
import type { Channel } from "@durablehooks/notices/domain/Channel";
import { Config, Effect, Option, Redacted, Result } from "effect";

/** The names the two settings are read under, here, in CI and in the bootstrap. */
export const urlName = "DURABLEHOOKS_SLACK_WEBHOOK_URL";
export const alertsUrlName = "DURABLEHOOKS_SLACK_ALERTS_WEBHOOK_URL";

/** Slack's host for incoming webhooks. */
export const slackHost = "hooks.slack.com";

/** Where each channel is posted. */
export interface Settings {
  readonly growth: Redacted.Redacted<URL>;
  readonly alerts: Redacted.Redacted<URL>;
}

/** The webhook a channel is posted to. */
export const webhookFor = (settings: Settings, channel: Channel) =>
  settings[channel];

/**
 * What is wrong with a webhook's address, or `None` if it will do. With
 * `local`, plain `http` to this machine will do too, for the tests. The
 * reason never repeats the address.
 */
export const webhookUrlProblem = (
  name: string,
  text: string,
  options: { readonly local: boolean },
): Option.Option<string> => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return Option.some(
      `${name} is not an address. Give the channel's incoming webhook, which starts https://${slackHost}/services/.`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    return Option.some(`${name} must not carry a user name or password.`);
  }
  const local =
    options.local &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
    (url.protocol === "http:" || url.protocol === "https:");
  if (local) {
    return Option.none();
  }
  if (url.protocol !== "https:" || url.hostname !== slackHost) {
    return Option.some(
      `${name} must be a Slack incoming webhook, https://${slackHost}/services/...: the address is the channel's credential, and notices go nowhere else.`,
    );
  }
  return Option.none();
};

/** A setting as given: unset and empty alike are `None`. */
const given = (value: Option.Option<Redacted.Redacted<string>>) =>
  Option.filter(
    Option.map(value, (secret) => Redacted.value(secret).trim()),
    (text) => text !== "",
  );

/**
 * The settings from what the stack was given: `None` for neither, or the
 * reason they cannot be used.
 */
export const settingsOf = (values: {
  readonly url: Option.Option<Redacted.Redacted<string>>;
  readonly alertsUrl: Option.Option<Redacted.Redacted<string>>;
}): Result.Result<Option.Option<Settings>, string> => {
  const growth = given(values.url);
  const alerts = given(values.alertsUrl);
  if (Option.isNone(growth)) {
    return Option.isNone(alerts)
      ? Result.succeed(Option.none())
      : Result.fail(
          `${alertsUrlName} is set and ${urlName} is not. Set ${urlName} for everything, and ${alertsUrlName} only to send alerts elsewhere.`,
        );
  }
  for (const [name, text] of [
    [urlName, growth.value],
    ...Option.match(alerts, {
      onNone: () => [],
      onSome: (url) => [[alertsUrlName, url] as const],
    }),
  ] as const) {
    const problem = webhookUrlProblem(name, text, { local: true });
    if (Option.isSome(problem)) {
      return Result.fail(problem.value);
    }
  }
  const growthUrl = Redacted.make(new URL(growth.value));
  return Result.succeed(
    Option.some({
      growth: growthUrl,
      alerts: Option.match(alerts, {
        onNone: () => growthUrl,
        onSome: (url) => Redacted.make(new URL(url)),
      }),
    }),
  );
};

/**
 * The two settings as the notifier's outer Effect reads them, so Alchemy
 * binds them to it (as secrets, as it binds every `Config` read there).
 * Settings that cannot be used stop the stack when it is planned.
 */
export const settings = Effect.gen(function* () {
  const url = yield* Config.option(Config.Redacted(urlName));
  const alertsUrl = yield* Config.option(Config.Redacted(alertsUrlName));
  const read = settingsOf({ url, alertsUrl });
  if (Result.isFailure(read)) {
    return yield* Effect.die(new Error(read.failure));
  }
  return read.success;
});
