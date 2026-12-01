/**
 * The parts of `dh alerts` decided without the API: what `set` was asked
 * to change, where the webhook's address is read from, and how what the
 * API answers is told to a person. Kept apart from the commands
 * (`commands/Alerts.ts`) so each rule is tested on its own.
 *
 * The webhook's address is a secret (a Slack incoming webhook's is its
 * credential), so it is never an argument: `--webhook-url` takes no value,
 * and the address is read from standard input when one is piped in, or
 * asked for without echo (`SecretInput.ts`). It is never printed: the API
 * answers its host and last four, and so does `dh`.
 */
import type { AlertsView, MailOffered } from "@durablehooks/api/Alerts";
import type { Channel } from "@durablehooks/alerts/domain/AlertSettings";
import { DateTime, Option, Result, Schema } from "effect";
import type { From } from "./SecretInput.ts";

/** A flag of `dh alerts` was given something it cannot use. */
export class AlertsUsage extends Schema.TaggedError<AlertsUsage>()(
  "AlertsUsage",
  { message: Schema.String },
) {}

const usage = (message: string) => Result.fail(new AlertsUsage({ message }));

/** What `dh alerts set` changes: mail, the webhook, or both. */
export interface Change {
  readonly mail: boolean | undefined;
  readonly webhook: boolean;
}

/** What `set` was asked to change; asked nothing, it says how. */
export const changeOf = (options: {
  readonly mail: Option.Option<"on" | "off">;
  readonly webhookUrl: boolean;
  readonly fromEnv?: Option.Option<string>;
}): Result.Result<Change, AlertsUsage> => {
  const fromEnv = options.fromEnv ?? Option.none<string>();
  if (Option.isSome(fromEnv) && !options.webhookUrl) {
    return usage("--from-env goes with --webhook-url.");
  }
  return Option.isNone(options.mail) && !options.webhookUrl
    ? usage("Nothing to change. Pass --mail on|off, --webhook-url, or both.")
    : Result.succeed({
        mail: Option.match(options.mail, {
          onNone: () => undefined,
          onSome: (mail) => mail === "on",
        }),
        webhook: options.webhookUrl,
      });
};

/**
 * Where the webhook's address is read from: standard input when something
 * is piped in, else asked for without echo.
 */
export const webhookFrom = (
  stdinIsTerminal: boolean,
  fromEnv: Option.Option<string> = Option.none(),
): From =>
  Option.isSome(fromEnv)
    ? { _tag: "Variable", name: fromEnv.value }
    : stdinIsTerminal
      ? { _tag: "Prompt", message: "Alert webhook URL" }
      : { _tag: "Stdin" };

/** Nothing was given where the address was to be read. */
export const noWebhook = new AlertsUsage({
  message:
    "No webhook URL given. Pipe it in, use --from-env NAME, or run in a terminal to be prompted.",
});

/** The variable `--from-env` names is not set. */
export const unsetVariable = (name: string) =>
  new AlertsUsage({ message: `${name} is not set.` });

/** Whether mail can be chosen here, in words. */
export const offeredWords = (offered: MailOffered): string => {
  switch (offered) {
    case "yes":
      return "";
    case "mail-off":
      return " (mail unavailable here)";
    case "sign-in-off":
      return " (sign-in off: no members)";
  }
};

const at = (time: DateTime.Utc) => DateTime.formatIso(time);

/** Alert settings, as `get` and `set` print them. */
export const lines = (view: AlertsView): string =>
  [
    `Mail     ${view.mail ? "on" : "off"}${offeredWords(view.mailOffered)}`,
    view.webhook === null
      ? "Webhook  none"
      : `Webhook  ${view.webhook.host}  ending ${view.webhook.lastFour}  set ${at(view.webhook.setAt)} by ${view.webhook.setBy}`,
  ].join("\n");

/** What `remove-webhook` printed once it is removed. */
export const removedLine = "Removed the alert webhook";

const channelWords: Record<Channel, string> = {
  mail: "mail",
  webhook: "webhook",
};

/** What `test` handed a test alert to. */
export const testLine = (channels: ReadonlyArray<Channel>): string =>
  `Sent a test alert: ${channels.map((channel) => channelWords[channel]).join(", ")}`;

/** What a refused address is answered with. Its reason never quotes it. */
export const invalidWebhook = (reason: string): string =>
  `Webhook URL refused; nothing changed: ${reason}`;

/** What a test with nobody to tell is answered with. */
export const nothingToAlert =
  "No alert channel is on; nothing sent. Turn one on: dh alerts set --mail on (or --webhook-url)";
