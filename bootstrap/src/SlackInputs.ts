/**
 * The Slack app's settings the bootstrap gives CI, as it is told them:
 * three optional inputs, read from the shell that runs it
 * (docs/notices.md, "Settings").
 *
 * - `DURABLEHOOKS_SLACK_BOT_TOKEN`: the app's Bot User OAuth Token,
 *   `xoxb-...`. It becomes a secret of the GitHub environment
 *   `production`.
 * - `DURABLEHOOKS_SLACK_CHANNEL`: the ID of the channel for every notice,
 *   and for the deploy's own line.
 * - `DURABLEHOOKS_SLACK_ALERTS_CHANNEL`: optional, the ID of the channel
 *   alerts go to instead.
 *
 * The channels are not credentials, so they become variables of
 * `production`, as Acme's bootstrap sets `ACME_API_URL`. `deploy.yml`
 * passes all three to the stack. Each one not given is removed from
 * `production`, so a run of the bootstrap says the whole of what CI
 * deploys with, as it does for the operators' list: running it again
 * without them turns Slack off.
 *
 * They are checked here by the notifier's own rules (`problemOf`): the
 * token and the channel both or neither, the alerts channel never alone, a
 * bot token and not a user's or an app-level one, and channels by their
 * IDs. So a mistyped one stops the run with what is wrong, instead of
 * becoming a setting that stops every deploy. No message repeats the
 * token: it is the app's credential.
 */
import {
  alertsChannelName,
  channelName,
  given,
  problemOf,
  tokenName,
} from "@durablehooks/slack/SlackSettings";
import { Option, Redacted, Result } from "effect";

export { alertsChannelName, channelName, tokenName };

export interface SlackInputs {
  readonly token: Option.Option<Redacted.Redacted<string>>;
  readonly channel: Option.Option<string>;
  readonly alertsChannel: Option.Option<string>;
}

/** The inputs from the shell's values, or what is wrong with them. */
export const decode = (values: {
  readonly token: string | undefined;
  readonly channel: string | undefined;
  readonly alertsChannel: string | undefined;
}): Result.Result<SlackInputs, string> => {
  const inputs = {
    token: given(Option.fromUndefinedOr(values.token)),
    channel: given(Option.fromUndefinedOr(values.channel)),
    alertsChannel: given(Option.fromUndefinedOr(values.alertsChannel)),
  };
  const problem = problemOf(inputs);
  if (Option.isSome(problem)) {
    return Result.fail(problem.value);
  }
  return Result.succeed({
    ...inputs,
    token: Option.map(inputs.token, Redacted.make),
  });
};
