/**
 * The Slack webhooks the bootstrap gives CI, as it is told them: two
 * optional inputs, read from the shell that runs it (docs/notices.md,
 * "Settings").
 *
 * - `DURABLEHOOKS_SLACK_WEBHOOK_URL`: the channel for every notice, and
 *   for the deploy's own line.
 * - `DURABLEHOOKS_SLACK_ALERTS_WEBHOOK_URL`: optional, where alerts go
 *   instead.
 *
 * Each one given becomes a secret of the GitHub environment `production`,
 * which `deploy.yml` passes to the stack. Each one not given is removed
 * from it, so a run of the bootstrap says the whole of what CI deploys
 * with, as it does for the operators' list: running it again without them
 * turns Slack off.
 *
 * They are checked here, by the notifier's own rule but without its
 * exception for this machine (`webhookUrlProblem`), so a mistyped one stops
 * the run with what is wrong, instead of becoming a secret that stops
 * every deploy. The alerts webhook alone is refused, as the notifier
 * refuses it. No message repeats an address: it is the channel's
 * credential.
 */
import {
  alertsUrlName,
  urlName,
  webhookUrlProblem,
} from "@durablehooks/slack/SlackSettings";
import { Option, Redacted, Result } from "effect";

export { alertsUrlName, urlName };

export interface SlackInputs {
  readonly url: Option.Option<Redacted.Redacted<string>>;
  readonly alertsUrl: Option.Option<Redacted.Redacted<string>>;
}

/** An input as the shell gives it: unset and empty alike are `None`. */
const given = (text: string | undefined) =>
  Option.filter(
    Option.map(Option.fromUndefinedOr(text), (value) => value.trim()),
    (value) => value !== "",
  );

/** The inputs from the shell's values, or what is wrong with them. */
export const decode = (values: {
  readonly url: string | undefined;
  readonly alertsUrl: string | undefined;
}): Result.Result<SlackInputs, string> => {
  const url = given(values.url);
  const alertsUrl = given(values.alertsUrl);
  if (Option.isNone(url) && Option.isSome(alertsUrl)) {
    return Result.fail(
      `${alertsUrlName} is set and ${urlName} is not. Set ${urlName} for every notice, and ${alertsUrlName} only to send alerts elsewhere.`,
    );
  }
  for (const [name, value] of [
    [urlName, url],
    [alertsUrlName, alertsUrl],
  ] as const) {
    if (Option.isSome(value)) {
      const problem = webhookUrlProblem(name, value.value, { local: false });
      if (Option.isSome(problem)) {
        return Result.fail(problem.value);
      }
    }
  }
  return Result.succeed({
    url: Option.map(url, Redacted.make),
    alertsUrl: Option.map(alertsUrl, Redacted.make),
  });
};
