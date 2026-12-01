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
  type OperatorSlackChoice,
  type OperatorSlackProblem,
} from "@durablehooks/api/AdminApi";
import { Schema } from "effect";

/**
 * The alerts pick that sends alerts to the growth channel. Never a
 * channel's ID, which starts with C or G.
 */
export const sameAsGrowth = "same";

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
  text: `Slack answered missing_scope: the app was installed before it could list channels. Paste ${manifestPath} into the app's manifest, reinstall it to the workspace, and if Slack shows another token, run the bootstrap with it.`,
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
          ? `Slack could not be asked which app this is (${problem.code}). Try again in a moment.`
          : `Slack could not be asked for the channels (${problem.code}). Try again in a moment.`,
      retry: true,
      tone: "warning",
    };
  }
  if (problem.code === "missing_scope") {
    return missingScope;
  }
  return {
    title: "Slack refused the app's token",
    text: `Slack refused it (${problem.code}): the token was revoked, or the app was removed from the workspace. Reinstall the app, run the bootstrap again with the token Slack shows in ${tokenName}, and deploy.`,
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
        text: `This deployment has no Slack app's token, so nothing is posted to Slack and no channel can be chosen. Make the app from ${manifestPath}, run the bootstrap with its bot token in ${tokenName}, and deploy (docs/notices.md, "Making the app").`,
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
  /** A channel's ID, or `sameAsGrowth`. */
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

/** The alerts drop-down's choices: the growth channel first. */
export const alertsOptions = (
  channels: ReadonlyArray<OperatorSlackChannel>,
  chosen: { readonly id: string; readonly name: string } | null,
): ReadonlyArray<ChannelOption> => [
  {
    value: sameAsGrowth,
    label: "Same as growth",
    disabled: false,
    private: false,
    note: null,
  },
  ...channelOptions(channels, chosen),
];

/** Both drop-downs' values: growth `""` while none is picked. */
export interface Picks {
  readonly growth: string;
  readonly alerts: string;
}

/** What the drop-downs show of the choice made, before anything is picked. */
export const chosenPicks = (choice: OperatorSlackChoice | null): Picks => ({
  growth: choice?.growth.id ?? "",
  alerts: choice?.alerts?.id ?? sameAsGrowth,
});

/** What the drop-downs show: what was picked, else the choice made. */
export const picksOf = (
  picked: { readonly growth: string | null; readonly alerts: string | null },
  choice: OperatorSlackChoice | null,
): Picks => {
  const chosen = chosenPicks(choice);
  return {
    growth: picked.growth ?? chosen.growth,
    alerts: picked.alerts ?? chosen.alerts,
  };
};

/** Whether the picks differ from the choice made. */
export const changed = (
  picks: Picks,
  choice: OperatorSlackChoice | null,
): boolean => {
  const chosen = chosenPicks(choice);
  return picks.growth !== chosen.growth || picks.alerts !== chosen.alerts;
};

const isChannelId = Schema.is(OperatorSlackChannelId);

/**
 * What saving the picks asks the Worker for, or `null` while there is no
 * growth channel to ask for.
 */
export const requestOf = (
  picks: Picks,
): { readonly growth: string; readonly alerts: string | null } | null => {
  if (!isChannelId(picks.growth)) {
    return null;
  }
  if (picks.alerts === sameAsGrowth) {
    return { growth: picks.growth, alerts: null };
  }
  return isChannelId(picks.alerts)
    ? { growth: picks.growth, alerts: picks.alerts }
    : null;
};
