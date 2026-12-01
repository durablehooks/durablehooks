/**
 * The control plane's Slack settings: how choosing channels is recorded in
 * the operator log, and what Slack and the control database answered,
 * copied into the admin contract's own Schemas.
 *
 * The rules of a choice (which channels may be chosen, where each notice
 * goes) are the notices context's (`SlackChannels.ts`); the operator log is
 * tenancy's. This Worker joins them, as it joins a run of the canary to the
 * log (`CanaryRun.ts`): the choice is checked against what Slack lists,
 * then written inside `OperatorLog.record`.
 *
 * Nothing here carries the app's token: Slack's failures are its status
 * and error code only (`SlackUnavailable`, `SlackRejected`).
 */
import {
  OperatorSlackChannel,
  OperatorSlackChoice,
} from "@durablehooks/api/AdminApi";
import type {
  SlackRejected,
  SlackUnavailable,
} from "@durablehooks/notices/application/Slack";
import {
  type ChannelChoice,
  type ChannelListing,
  type ChosenChannel,
  choiceLabel,
  chooseAction,
  type SlackIdentity,
} from "@durablehooks/notices/domain/SlackChannels";
import {
  ActionName,
  type Target,
} from "@durablehooks/tenancy/domain/OperatorAction";

/** The action a choice is recorded as in the operator log. */
export const choiceAction = ActionName.make(chooseAction);

/**
 * What a choice is recorded as done to: Slack's channels, one target
 * whatever was chosen, so the Log narrowed to it is every choice; its
 * label the names chosen.
 */
export const choiceTarget = (choice: {
  readonly growth: ChosenChannel;
  readonly alerts: ChosenChannel | null;
}): Target => ({ kind: "slack", id: "channels", label: choiceLabel(choice) });

/** Why Slack could not be asked, in the contract's words. */
export const problemOf = (error: SlackUnavailable | SlackRejected) => ({
  kind:
    error._tag === "SlackUnavailable"
      ? ("unreachable" as const)
      : ("refused" as const),
  code: error.reason,
});

/** The app as `auth.test` named it. */
export const connected = (identity: SlackIdentity) => ({
  _tag: "Connected" as const,
  team: identity.team,
  teamId: identity.teamId,
  url: identity.url,
  bot: identity.bot,
  botId: identity.botId,
});

/** The channels Slack listed. */
export const listed = (listing: ChannelListing) => ({
  _tag: "Listed" as const,
  channels: listing.channels.map(
    (channel) =>
      new OperatorSlackChannel({
        id: channel.id,
        name: channel.name,
        private: channel.private,
        member: channel.member,
      }),
  ),
  complete: listing.complete,
});

/** A choice, field by field. */
export const choice = (chosen: ChannelChoice): OperatorSlackChoice =>
  new OperatorSlackChoice({
    growth: { id: chosen.growth.id, name: chosen.growth.name },
    alerts:
      chosen.alerts === null
        ? null
        : { id: chosen.alerts.id, name: chosen.alerts.name },
    chosenAt: chosen.at,
    chosenBy: chosen.by,
  });

/** What a failure to ask Slack says, in a sentence. */
export const problemWords = (problem: ReturnType<typeof problemOf>): string =>
  problem.kind === "unreachable"
    ? `Slack could not be asked for the channels (${problem.code}). Try again.`
    : problem.code === "missing_scope"
      ? "Slack refused to list the channels: the app lacks the scopes to read them. Reinstall it from docs/slack-app.yaml."
      : `Slack refused to list the channels (${problem.code}). Check the app's bot token.`;
