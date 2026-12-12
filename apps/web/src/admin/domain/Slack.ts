/**
 * Slack's settings in words, and the channels an operator is choosing.
 *
 * What the admin Worker answered (the app, its channels, the choice) is
 * said here as a screen says it: why the app is not connected and what to
 * do about it, a channel by its name, and which channels can be picked.
 * A channel the app is not in is offered but cannot be picked: the Worker
 * would refuse it, and the notifier could not post there.
 *
 * What the operator picked is kept apart from what was chosen: a pick left
 * alone follows the choice, so the screen shows the choice until something
 * else is picked. Pure functions, so the view and `update` agree.
 */
import {
  type OperatorSlackApp,
  type OperatorSlackChannel,
  OperatorSlackChannelId,
  OperatorSlackDestination,
  type OperatorSlackChoice,
  type OperatorSlackProblem,
} from "@durablehooks/api/AdminApi";
import { Schema } from "effect";

/** The original growth channel is the default for optional routes except deploys. */
export const destinations = OperatorSlackDestination.literals;
export type Destination = typeof OperatorSlackDestination.Type;
const sameAsDefault = "same";
const off = "off";

/** The variable the bootstrap takes the app's bot token from. */
export const tokenName = "DURABLEHOOKS_SLACK_BOT_TOKEN";

/** The app's manifest, from which it is made and reinstalled. */
export const manifestPath = "docs/slack-app.yaml";

/** A channel as Slack people write it. */
export const channelName = (name: string): string => `#${name}`;

/** What a part of Slack's settings says when it is not as it should be. */
export interface Said {
  readonly title: string;
  readonly text: string;
  /** Whether asking again at once may help. */
  readonly retry: boolean;
  /**
   * How it reads: not set up (`unset`, the usual state of a stack with no
   * Slack), out of reach for now (`warning`), or broken (`destructive`).
   */
  readonly tone: "unset" | "warning" | "destructive";
}

const missingScope: Said = {
  title: "The app cannot read the channels",
  text: `Slack answered missing_scope. Paste ${manifestPath} into the app's manifest, reinstall it, and run the bootstrap with any new token.`,
  retry: false,
  tone: "destructive",
};

/** Why Slack could not be asked, for the app or for its channels. */
const problemSaid = (
  problem: typeof OperatorSlackProblem.Type,
  asked: "app" | "channels",
): Said => {
  if (problem.kind === "unreachable") {
    return {
      title: "Slack did not answer",
      text:
        asked === "app"
          ? `Asking which app this is failed (${problem.code}). Try again in a moment.`
          : `Asking for the channels failed (${problem.code}). Try again in a moment.`,
      retry: true,
      tone: "warning",
    };
  }
  if (problem.code === "missing_scope") {
    return missingScope;
  }
  return {
    title: "Slack refused the app's token",
    text: `Slack answered ${problem.code}. Reinstall the app, run the bootstrap again with its new token in ${tokenName}, and deploy.`,
    retry: false,
    tone: "destructive",
  };
};

/** Why the app is not connected, or `null` when it is. */
export const appSaid = (app: typeof OperatorSlackApp.Type): Said | null => {
  switch (app._tag) {
    case "Connected":
      return null;
    case "NotSet":
      return {
        title: "No Slack app is set",
        text: `Make the app from ${manifestPath}, run the bootstrap with its bot token in ${tokenName}, and deploy.`,
        retry: false,
        tone: "unset",
      };
    case "Failed":
      return problemSaid(app.problem, "app");
  }
};

/** Why the channels could not be listed. */
export const channelsSaid = (problem: typeof OperatorSlackProblem.Type): Said =>
  problemSaid(problem, "channels");

/** One choice a drop-down offers. */
export const ChannelOption = Schema.Struct({
  /** A channel's ID, or the fallback for this destination. */
  value: Schema.String,
  label: Schema.String,
  /** Offered, and cannot be picked. */
  disabled: Schema.Boolean,
  private: Schema.Boolean,
  /** Why it cannot be picked, in a few words. */
  note: Schema.NullOr(Schema.String),
});
export type ChannelOption = typeof ChannelOption.Type;

const optionOf = (channel: OperatorSlackChannel): ChannelOption => ({
  value: channel.id,
  label: channelName(channel.name),
  disabled: !channel.member,
  private: channel.private,
  note: channel.member ? null : "Invite the app first",
});

/**
 * The channels a drop-down offers, in Slack's order, and the one chosen
 * now if Slack does not list it any more (archived, or past the thousand
 * read): it is shown, and cannot be picked again.
 */
export const channelOptions = (
  channels: ReadonlyArray<OperatorSlackChannel>,
  chosen: { readonly id: string; readonly name: string } | null,
): ReadonlyArray<ChannelOption> => {
  const options = channels.map(optionOf);
  return chosen === null || channels.some((channel) => channel.id === chosen.id)
    ? options
    : [
        {
          value: chosen.id,
          label: channelName(chosen.name),
          disabled: true,
          private: false,
          note: "Not listed now",
        },
        ...options,
      ];
};

/** An explicit off option keeps deploys out of the default feed. */
export const optionalOptions = (
  channel: Exclude<Destination, "growth">,
  channels: ReadonlyArray<OperatorSlackChannel>,
  chosen: { readonly id: string; readonly name: string } | null,
): ReadonlyArray<ChannelOption> => [
  {
    value: channel === "deploys" ? off : sameAsDefault,
    label: channel === "deploys" ? "Off" : "Same as default",
    disabled: false,
    private: false,
    note: null,
  },
  ...channelOptions(channels, chosen),
];

type Picks = Readonly<Record<Destination, string>>;

/** A null pick follows the saved value, including on refetch. */
export const picksOf = (
  picked: Readonly<Record<Destination, string | null>>,
  choice: OperatorSlackChoice | null,
): Picks => ({
  growth: picked.growth ?? choice?.growth.id ?? "",
  alerts: picked.alerts ?? choice?.alerts?.id ?? sameAsDefault,
  usage: picked.usage ?? choice?.usage?.id ?? sameAsDefault,
  deploys: picked.deploys ?? choice?.deploys?.id ?? off,
});

export const noPicks = {
  growth: null,
  alerts: null,
  usage: null,
  deploys: null,
};

export const changed = (
  picks: Picks,
  choice: OperatorSlackChoice | null,
): boolean => {
  const saved = picksOf(noPicks, choice);
  return destinations.some((channel) => picks[channel] !== saved[channel]);
};

const Channels = Schema.Struct({
  growth: OperatorSlackChannelId,
  alerts: Schema.NullOr(OperatorSlackChannelId),
  usage: Schema.NullOr(OperatorSlackChannelId),
  deploys: Schema.NullOr(OperatorSlackChannelId),
});
const isChoice = Schema.is(Channels);

/** Only send valid Slack IDs and explicit nulls for the fallback options. */
export const requestOf = (picks: Picks): typeof Channels.Type | null => {
  const request = {
    growth: picks.growth,
    alerts: picks.alerts === sameAsDefault ? null : picks.alerts,
    usage: picks.usage === sameAsDefault ? null : picks.usage,
    deploys: picks.deploys === off ? null : picks.deploys,
  };
  return isChoice(request) ? request : null;
};
