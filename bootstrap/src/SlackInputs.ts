/**
 * The Slack app's token the bootstrap gives CI, as it is told it: one
 * optional input, read from the shell that runs it (docs/notices.md,
 * "Channels and settings").
 *
 * - `DURABLEHOOKS_SLACK_BOT_TOKEN`: the app's Bot User OAuth Token,
 *   `xoxb-...`. It becomes a secret of the GitHub environment
 *   `production`, which `deploy.yml` passes to the stack, and the stack
 *   binds to the notifier and the admin Worker.
 *
 * Which channels notices go to is not given here: operators choose them in
 * the control plane, and change them there, with no bootstrap and no
 * deploy. The token is the only credential, and changes only when the app
 * is reinstalled.
 *
 * Not given, it is removed from `production`, so a run of the bootstrap
 * says the whole of what CI deploys with, as it does for the operators'
 * list: running it again without it turns Slack off. It is checked here by
 * the Workers' own rule (`tokenProblem`): a bot token, not a user's or an
 * app-level one. So a mistyped one stops the run with what is wrong,
 * instead of becoming a setting that stops every deploy. No message
 * repeats the token: it is the app's credential.
 */
import {
  given,
  tokenName,
  tokenProblem,
} from "@durablehooks/slack/SlackSettings";
import { Option, Redacted, Result } from "effect";

export { tokenName };

export interface SlackInputs {
  readonly token: Option.Option<Redacted.Redacted<string>>;
}

/** The input from the shell's value, or what is wrong with it. */
export const decode = (values: {
  readonly token: string | undefined;
}): Result.Result<SlackInputs, string> => {
  const token = given(Option.fromUndefinedOr(values.token));
  const problem = Option.flatMap(token, (text) =>
    tokenProblem(tokenName, text),
  );
  if (Option.isSome(problem)) {
    return Result.fail(problem.value);
  }
  return Result.succeed({ token: Option.map(token, Redacted.make) });
};
